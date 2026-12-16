import { getCurrency } from "./currency-registry.js";
const SESSION_SECONDS = 604800;

function json(data, status = 200, headers = {}) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
            ...headers
        }
    });
}

function token() {
    return Array.from(
        crypto.getRandomValues(new Uint8Array(32)),
        b => b.toString(16).padStart(2, "0")
    ).join("");
}

async function digest(value) {
    const result = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(value)
    );
    return Array.from(new Uint8Array(result),
        b => b.toString(16).padStart(2, "0")).join("");
}

async function hashPassword(password, salt) {
    const key = await crypto.subtle.importKey(
        "raw", new TextEncoder().encode(password),
        "PBKDF2", false, ["deriveBits"]
    );
    const bits = await crypto.subtle.deriveBits({
        name: "PBKDF2",
        salt,
        iterations: 100000,
        hash: "SHA-256"
    }, key, 256);
    return Array.from(new Uint8Array(bits),
        b => b.toString(16).padStart(2, "0")).join("");
}

function parseMoneyToMinorUnits(value, currency) {
  const info = getCurrency(currency);
  if (!info) return null;

  const raw = String(value ?? "").trim();

  if (!/^[0-9]+(?:\.[0-9]+)?$/.test(raw)) {
    return null;
  }

  const parts = raw.split(".");
  const whole = parts[0];
  const fraction = parts[1] || "";

  if (fraction.length > info.minorUnits) return null;

  const scale = 10n ** BigInt(info.minorUnits);
  const paddedFraction = (
    fraction + "0".repeat(info.minorUnits)
  ).slice(0, info.minorUnits);

  const amount =
    BigInt(whole) * scale +
    BigInt(paddedFraction || "0");

  if (
    amount <= 0n ||
    amount > BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    return null;
  }

  return Number(amount);
}
function cookie(request) {
    const item = (request.headers.get("Cookie") || "")
        .split(";").map(v => v.trim())
        .find(v => v.startsWith("everreach_session="));
    return item ? item.split("=").slice(1).join("=") : null;
}

function sessionCookie(value) {
    return `everreach_session=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_SECONDS}`;
}

async function getUser(request, db) {
    const value = cookie(request);
    if (!value) return null;

    const hash = await digest(value);
    const session = await db.prepare(
        "SELECT email, expires_at FROM sessions WHERE token_hash = ?"
    ).bind(hash).first();

    if (!session) return null;

    if (session.expires_at <= Math.floor(Date.now() / 1000)) {
        await db.prepare(
            "DELETE FROM sessions WHERE token_hash = ?"
        ).bind(hash).run();
        return null;
    }

  const user = await db.prepare(
    "SELECT email, role, status FROM users WHERE email = ?"
  ).bind(session.email).first();

  if (!user || user.status !== "active") {
    await db.prepare(
      "DELETE FROM sessions WHERE token_hash = ?"
    ).bind(hash).run();
    return null;
  }

  return user;
}

async function requireAdmin(request, db) {
  const user = await getUser(request, db);

  if (!user) {
    return {
      authorized: false,
      response: json({error:"Authentication required."},401)
    };
  }

  if (user.role !== "admin") {
    return {
      authorized: false,
      response: json({error:"Admin access required."},403)
    };
  }

  return {authorized:true,user};
}

async function logActivity(db, actorEmail, targetEmail, eventType, details = null) {
  try {
    await db.prepare(
      "INSERT INTO activity_logs (actor_email, target_email, event_type, details, created_at) VALUES (?, ?, ?, ?, ?)"
    ).bind(
      actorEmail || null,
      targetEmail || null,
      eventType,
      details,
      new Date().toISOString()
    ).run();
  } catch (error) {
    console.error("Activity logging failed:", error);
  }
}

async function getUsdExchangeRate(currency) {
    const base = String(currency || "").trim().toUpperCase();

    if (!getCurrency(base)) {
        throw new Error("Unsupported currency.");
    }

    const retrievedAt = new Date().toISOString();

    if (base === "USD") {
        return {
            rate: "1",
            provider: "identity",
            rateDate: retrievedAt.slice(0, 10),
            retrievedAt
        };
    }

    const url = `https://api.frankfurter.dev/v2/rate/${encodeURIComponent(base)}/USD`;

    const response = await fetch(url, {
        headers: { "Accept": "application/json" }
    });

    if (!response.ok) {
        throw new Error(`Exchange-rate provider returned HTTP ${response.status}.`);
    }

    const data = await response.json();

    if (
        !data ||
        data.base !== base ||
        data.quote !== "USD" ||
        typeof data.date !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(data.date) ||
        !Number.isFinite(data.rate) ||
        data.rate <= 0
    ) {
        throw new Error("Invalid exchange-rate response.");
    }

    const parsedDate = new Date(`${data.date}T00:00:00.000Z`);

    if (
        Number.isNaN(parsedDate.getTime()) ||
        parsedDate.toISOString().slice(0, 10) !== data.date ||
        parsedDate.getTime() > Date.now()
    ) {
        throw new Error("Invalid exchange-rate date.");
    }

    return {
        rate: String(data.rate),
        provider: "Frankfurter",
        rateDate: data.date,
        retrievedAt
    };
}

function convertToUsdMinorUnits(amountMinor, currency, rate) {
    const info = getCurrency(currency);

    if (
        !info ||
        !Number.isSafeInteger(amountMinor) ||
        amountMinor <= 0
    ) {
        throw new Error("Invalid amount or currency for USD conversion.");
    }

    const match = String(rate).match(
        /^([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/
    );

    if (!match) {
        throw new Error("Invalid exchange-rate number.");
    }

    const fraction = match[2] || "";
    const exponent = Number(match[3] || 0);

    if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 100) {
        throw new Error("Exchange-rate precision is outside the supported range.");
    }

    let numerator = BigInt(match[1] + fraction);
    let scale = fraction.length - exponent;

    if (scale < 0) {
        numerator *= 10n ** BigInt(-scale);
        scale = 0;
    }

    const denominator = 10n ** BigInt(scale + info.minorUnits);
    const usdNumerator = BigInt(amountMinor) * numerator * 100n;

    const rounded = (usdNumerator + denominator / 2n) / denominator;

    if (rounded <= 0n || rounded > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error("Converted USD amount is outside the supported range.");
    }

    return Number(rounded);
}

async function getPayPalAccess(env) {
  const clientId = String(env.PAYPAL_CLIENT_ID || "").trim();
  const clientSecret = env.PAYPAL_CLIENT_SECRET;
  const environment = String(env.PAYPAL_ENVIRONMENT || "live").toLowerCase();

  if (!clientId || !clientSecret) {
    throw new Error("PayPal credentials are not configured.");
  }

  let base;

  if (environment === "live") {
    base = "https://api-m.paypal.com";
  } else if (environment === "sandbox") {
    base = "https://api-m.sandbox.paypal.com";
  } else {
    throw new Error("Invalid PayPal environment.");
  }

  const credentials = btoa(clientId + ":" + clientSecret);

  const response = await fetch(base + "/v1/oauth2/token", {
    method: "POST",
    headers: {
      "Authorization": "Basic " + credentials,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: "grant_type=client_credentials"
  });

  const data = await response.json();

  if (!response.ok || !data.access_token) {
    throw new Error("PayPal authentication failed.");
  }

  return {
    base,
    accessToken: data.access_token,
    environment
  };
}


function isCloudinaryImageUrl(value, cloudName) {
  if (typeof value !== "string" || !value.trim()) return false;

  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname === "res.cloudinary.com" &&
      url.pathname.startsWith(`/${cloudName}/image/upload/`)
    );
  } catch {
    return false;
  }
}

function validateCampaignTheme(theme, cloudName) {
  if (!theme || typeof theme !== "object" || Array.isArray(theme)) {
    throw new Error("Invalid campaign theme.");
  }

  const allowedFonts = ["Inter", "Caveat", "Playfair Display"];
  const fontFamily = theme.fontFamily || "Inter";

  if (!allowedFonts.includes(fontFamily)) {
    throw new Error("Select a supported campaign font.");
  }

  const colors = {
    accentColor: theme.accentColor || "#F5C542",
    bgColor: theme.bgColor || "#131826",
    textColor: theme.textColor || "#FFFFFF"
  };

  for (const [name, value] of Object.entries(colors)) {
    if (typeof value !== "string" || !/^#[0-9A-Fa-f]{6}$/.test(value)) {
      throw new Error(`Invalid campaign ${name}.`);
    }
  }

  const logoUrl = theme.logoUrl || null;
  const bannerUrl = theme.bannerUrl || null;

  if (logoUrl && !isCloudinaryImageUrl(logoUrl, cloudName)) {
    throw new Error("The company logo must be uploaded through Cloudinary.");
  }

  if (bannerUrl && !isCloudinaryImageUrl(bannerUrl, cloudName)) {
    throw new Error("The cover banner must be uploaded through Cloudinary.");
  }

  return {
    logoUrl,
    bannerUrl,
    fontFamily,
    ...colors
  };
}

function validateCampaignQuestions(questions, cloudName) {
  if (!Array.isArray(questions) || questions.length > 30) {
    throw new Error("A campaign can contain up to 30 survey questions.");
  }

  return questions.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`Invalid survey question ${index + 1}.`);
    }

    const text = String(item.text || "").trim();
    const type = String(item.type || "");

    if (!text || text.length > 500) {
      throw new Error(`Question ${index + 1} must contain 1 to 500 characters.`);
    }

    if (!["multiple_choice", "star_rating", "short_text"].includes(type)) {
      throw new Error(`Question ${index + 1} has an unsupported type.`);
    }

    let options = [];

    if (type === "multiple_choice") {
      if (!Array.isArray(item.options) || item.options.length < 2 || item.options.length > 10) {
        throw new Error(`Question ${index + 1} needs between 2 and 10 answer options.`);
      }

      options = item.options.map(option => String(option || "").trim());

      if (options.some(option => !option || option.length > 120)) {
        throw new Error(`Question ${index + 1} has an invalid answer option.`);
      }
    }

    const imageUrl = item.imageUrl || null;

    if (imageUrl && !isCloudinaryImageUrl(imageUrl, cloudName)) {
      throw new Error(`Question ${index + 1} image must be uploaded through Cloudinary.`);
    }

    return {
      text,
      type,
      options,
      imageUrl
    };
  });
}

async function api(request, env) {
    const path = new URL(request.url).pathname;
    const db = env.DB;

    if (!db) return json({error:"Database binding DB is missing."},500);

    if (path === "/api/health" && request.method === "GET") {
        return json({ok:true,service:"EVERREACH"});
    }

    if (path === "/api/signup" && request.method === "POST") {
        try {
            const body = await request.json();
            const email = String(body.email || "").trim().toLowerCase();
            const password = String(body.password || "");

            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
                return json({error:"Enter a valid email address."},400);

            if (password.length < 8)
                return json({error:"Password must contain at least 8 characters."},400);

            if (body.ageConfirmed !== true)
                return json({error:"You must confirm that you are at least 18 years old."},400);

            const salt = crypto.getRandomValues(new Uint8Array(16));
            const saltText = Array.from(salt,
                b => b.toString(16).padStart(2,"0")).join("");
            const passwordHash = await hashPassword(password,salt);

            await db.prepare(
                "INSERT INTO users (email,password_hash,role,created_at) VALUES (?,?,?,?)"
            ).bind(
                email,
                saltText + ":" + passwordHash,
                "user",
                new Date().toISOString()
            ).run();

            return json({ok:true,message:"Account created. You can now sign in."},201);
        } catch (error) {
            if (String(error.message).toLowerCase().includes("unique"))
                return json({error:"This email is already registered."},409);
            console.error(error);
            return json({error:"Account creation failed."},500);
        }
    }

    if (path === "/api/company/register" && request.method === "POST") {
    try {
      const body = await request.json();

      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const legalName = String(body.legalName || "").trim();
      const displayName = String(body.displayName || "").trim();
      const registrationNumber = String(body.registrationNumber || "").trim();
      const countryCode = String(body.countryCode || "").trim().toUpperCase();
      const baseCurrency = String(body.baseCurrency || "").trim().toUpperCase();
      const website = String(body.website || "").trim();
      const contactPhone = String(body.contactPhone || "").trim();

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        return json({error:"Enter a valid owner email address."},400);

      if (password.length < 8 || password.length > 128)
        return json({error:"Password must contain 8 to 128 characters."},400);

      if (body.ageConfirmed !== true)
        return json({error:"You must confirm that you are at least 18 years old."},400);

      if (!legalName || legalName.length > 180)
        return json({error:"Enter a valid legal company name."},400);

      if (!displayName || displayName.length > 120)
        return json({error:"Enter a valid business display name."},400);

      if (!/^[A-Z]{2}$/.test(countryCode))
        return json({error:"Enter a valid two-letter country code."},400);

      if (!getCurrency(baseCurrency))
    return json({error:"Select a supported ISO 4217 currency."},400);

      if (registrationNumber.length > 100 || contactPhone.length > 40)
        return json({error:"Registration number or phone number is too long."},400);

      if (website) {
        try {
          const parsedWebsite = new URL(website);
          if (!["http:", "https:"].includes(parsedWebsite.protocol))
            throw new Error("Invalid protocol");
        } catch {
          return json({error:"Enter a valid website URL beginning with https:// or http://."},400);
        }
      }

      const salt = crypto.getRandomValues(new Uint8Array(16));
      const saltText = Array.from(
        salt,
        b => b.toString(16).padStart(2,"0")
      ).join("");

      const passwordHash = await hashPassword(password,salt);
      const now = new Date().toISOString();

      await db.batch([
        db.prepare(
          "INSERT INTO users (email,password_hash,role,created_at,status) VALUES (?,?,?,?,?)"
        ).bind(
          email,
          saltText + ":" + passwordHash,
          "company",
          now,
          "active"
        ),

        db.prepare(
          `INSERT INTO companies (
            owner_email,legal_name,display_name,registration_number,
            country_code,base_currency,website,contact_phone,
            verification_status,created_at,updated_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`
        ).bind(
          email,
          legalName,
          displayName,
          registrationNumber || null,
          countryCode,
          baseCurrency,
          website || null,
          contactPhone || null,
          "pending",
          now,
          now
        ),

        db.prepare(
          `INSERT INTO company_wallets (
            company_id,currency,created_at,updated_at
          )
          SELECT id,base_currency,?,?
          FROM companies
          WHERE owner_email = ?`
        ).bind(now,now,email)
      ]);

      await logActivity(
        db,
        email,
        email,
        "company_registration",
        "Company registered and submitted for administrator approval"
      );

      return json({
        ok:true,
        message:"Company registration received. Your account is awaiting administrator approval.",
        verificationStatus:"pending"
      },201);

    } catch (error) {
      if (String(error.message).toLowerCase().includes("unique"))
        return json({error:"This email is already registered."},409);

      console.error("Company registration failed:",error);
      return json({error:"Company registration failed. Please try again."},500);
    }
  }

  if (path === "/api/login" && request.method === "POST") {
        try {
            const body = await request.json();
            const email = String(body.email || "").trim().toLowerCase();
            const password = String(body.password || "");

            const user = await db.prepare(
                "SELECT email,password_hash,role,status FROM users WHERE email = ?"
            ).bind(email).first();

            if (!user) {

              await logActivity(db, email, email, "login_failed", "Account not found");

              return json({error:"Incorrect email or password."},401);

            }

    if (user.status !== "active") {

      await logActivity(db, email, email, "login_blocked", "Account suspended");

      return json({error:"Your account is suspended. Contact support."},403);

    }

            const parts = user.password_hash.split(":");
            if (parts.length !== 2)
                return json({error:"Account password format is invalid."},500);

            const salt = new Uint8Array(
                parts[0].match(/.{2}/g).map(v => parseInt(v,16))
            );
            const actual = await hashPassword(password,salt);

            if (actual !== parts[1]) {

              await logActivity(db, email, email, "login_failed", "Incorrect password");

              return json({error:"Incorrect email or password."},401);

            }

            if (user.role === "company") {
        const company = await db.prepare(
            "SELECT verification_status FROM companies WHERE owner_email = ?"
        ).bind(email).first();

        if (!company || company.verification_status !== "approved") {
            const status = company?.verification_status || "missing";
            const messages = {
                pending: "Your company application is awaiting administrator approval.",
                rejected: "Your company application was rejected. Please contact support.",
                suspended: "Your company account is suspended. Please contact support.",
                missing: "Company profile not found. Please contact support."
            };

            await logActivity(
                db,
                email,
                email,
                "company_login_blocked",
                "Company login blocked: " + status
            );

            return json({
                error: messages[status] || "Your company account is not approved."
            },403);
        }
    }

    const value = token();
            const tokenHash = await digest(value);
            const expires = Math.floor(Date.now()/1000) + SESSION_SECONDS;

            await db.prepare(
                "INSERT INTO sessions (token_hash,email,expires_at) VALUES (?,?,?)"
            ).bind(tokenHash,email,expires).run();

    await db.prepare(
      "UPDATE users SET last_login = ? WHERE email = ?"
    ).bind(new Date().toISOString(),email).run();
    await logActivity(db, email, email, "login_success", "Successful login");

            return json({
                ok:true,
                message:"Login successful.",
                user:{email:user.email,role:user.role}
            },200,{"Set-Cookie":sessionCookie(value)});
        } catch (error) {
            console.error(error);
            return json({error:"Login failed."},500);
        }
    }


  if (path === "/api/admin/companies" && request.method === "GET") {
    try {
      const access = await requireAdmin(request, db);
      if (!access.authorized) return access.response;

      const status = new URL(request.url).searchParams.get("status") || "pending";

      if (!["pending", "approved", "rejected", "suspended"].includes(status)) {
        return json({error:"Invalid company status."},400);
      }

      const result = await db.prepare(`
        SELECT
          c.id,
          c.owner_email,
          c.legal_name,
          c.display_name,
          c.registration_number,
          c.country_code,
          c.base_currency,
          c.website,
          c.contact_phone,
          c.verification_status,
          c.rejection_reason,
          c.created_at,
          c.reviewed_by,
          c.reviewed_at,
          u.status AS account_status
        FROM companies c
        JOIN users u ON u.email = c.owner_email
        WHERE c.verification_status = ?
          AND (? != 'approved' OR u.status = 'active')
        ORDER BY c.created_at DESC
        LIMIT 200
      `).bind(status, status).all();

      return json({
        ok:true,
        companies:result.results || [],
        count:(result.results || []).length
      });
    } catch (error) {
      console.error(error);
      return json({error:"Could not retrieve company applications."},500);
    }
  }

  if (path === "/api/admin/companies/approve" && request.method === "POST") {
    try {
      const access = await requireAdmin(request, db);
      if (!access.authorized) return access.response;

      const body = await request.json();
      const companyId = Number(body.companyId);

      if (!Number.isSafeInteger(companyId) || companyId < 1) {
        return json({error:"A valid company ID is required."},400);
      }

      const company = await db.prepare(
        "SELECT id, owner_email, verification_status FROM companies WHERE id = ?"
      ).bind(companyId).first();

      if (!company) return json({error:"Company application not found."},404);

      if (company.verification_status !== "pending") {
        return json({error:"Only pending applications can be approved."},409);
      }

      const now = new Date().toISOString();

      const result = await db.prepare(`
        UPDATE companies
        SET verification_status = 'approved',
            rejection_reason = NULL,
            reviewed_by = ?,
            reviewed_at = ?,
            updated_at = ?
        WHERE id = ? AND verification_status = 'pending'
      `).bind(access.user.email,now,now,companyId).run();

    if (!result.meta || result.meta.changes !== 1) {
        return json({error:"Application changed. Refresh and try again."},409);
      }

      await logActivity(
        db,
        access.user.email,
        company.owner_email,
        "company_approved",
        "Administrator approved company application"
      );

      return json({ok:true,message:"Company application approved."});
    } catch (error) {
      console.error(error);
      return json({error:"Could not approve company application."},500);
    }
  }

  if (path === "/api/admin/companies/reject" && request.method === "POST") {
    try {
      const access = await requireAdmin(request, db);
      if (!access.authorized) return access.response;

      const body = await request.json();
      const companyId = Number(body.companyId);
      const reason = String(body.reason || "").trim();

      if (!Number.isSafeInteger(companyId) || companyId < 1) {
        return json({error:"A valid company ID is required."},400);
      }

      if (reason.length < 5 || reason.length > 500) {
        return json({error:"Rejection reason must contain 5 to 500 characters."},400);
      }

      const company = await db.prepare(
        "SELECT id, owner_email, verification_status FROM companies WHERE id = ?"
      ).bind(companyId).first();

      if (!company) return json({error:"Company application not found."},404);

      if (company.verification_status !== "pending") {
        return json({error:"Only pending applications can be rejected."},409);
      }

      const now = new Date().toISOString();

      const result = await db.prepare(`
        UPDATE companies
        SET verification_status = 'rejected',
            rejection_reason = ?,
            reviewed_by = ?,
            reviewed_at = ?,
            updated_at = ?
        WHERE id = ? AND verification_status = 'pending'
      `).bind(reason,access.user.email,now,now,companyId).run();

    if (!result.meta || result.meta.changes !== 1) {
        return json({error:"Application changed. Refresh and try again."},409);
      }

      await logActivity(
        db,
        access.user.email,
        company.owner_email,
        "company_rejected",
        "Company application rejected: " + reason
      );

      return json({ok:true,message:"Company application rejected."});
    } catch (error) {
      console.error(error);
      return json({error:"Could not reject company application."},500);
    }
  }


if (
  path === "/api/admin/withdrawals" &&
  request.method === "GET"
) {
  try {
    const access = await requireAdmin(request, db);
    if (!access.authorized) return access.response;

    const result = await db.prepare(`
      SELECT
        w.id,
        w.company_id,
        w.wallet_id,
        w.amount_minor,
        w.currency,
        w.status,
        w.request_note,
        w.rejection_reason,
        w.failure_reason,
        w.requested_at,
        w.reviewed_by,
        w.reviewed_at,
        w.processed_at,
        c.display_name,
        c.legal_name,
        c.owner_email
      FROM company_withdrawals w
      JOIN companies c ON c.id = w.company_id
      ORDER BY
        CASE WHEN w.status = 'pending' THEN 0 ELSE 1 END,
        w.requested_at DESC
      LIMIT 200
    `).all();

    return json({
      ok:true,
      withdrawals:result.results || [],
      count:(result.results || []).length
    });
  } catch (error) {
    console.error("Admin withdrawal retrieval failed:",error);
    return json({error:"Could not retrieve withdrawal requests."},500);
  }
}

if (
  path === "/api/admin/withdrawals/approve" &&
  request.method === "POST"
) {
  try {
    const access = await requireAdmin(request, db);
    if (!access.authorized) return access.response;

    let body;
    try {
      body = await request.json();
    } catch {
      return json({error:"Invalid request body."},400);
    }

    const withdrawalId = Number(body.withdrawalId);

    if (!Number.isSafeInteger(withdrawalId) || withdrawalId < 1) {
      return json({error:"A valid withdrawal ID is required."},400);
    }

    const now = new Date().toISOString();

    const result = await db.prepare(`
      UPDATE company_withdrawals
      SET status = 'approved',
          reviewed_by = ?,
          reviewed_at = ?
      WHERE id = ? AND status = 'pending'
    `).bind(access.user.email,now,withdrawalId).run();

    if (!result.meta || result.meta.changes !== 1) {
      return json({
        error:"Withdrawal not found or no longer pending. Refresh and try again."
      },409);
    }

    const withdrawal = await db.prepare(`
      SELECT id, company_id, amount_minor, currency, status,
             reviewed_by, reviewed_at
      FROM company_withdrawals
      WHERE id = ?
    `).bind(withdrawalId).first();

    await logActivity(
      db,
      access.user.email,
      null,
      "company_withdrawal_approved",
      "Withdrawal request #" + withdrawalId + " approved. Funds remain reserved until verified payout."
    );

    return json({
      ok:true,
      message:"Withdrawal approved. It has not been paid.",
      withdrawal
    });
  } catch (error) {
    console.error("Admin withdrawal approval failed:",error);
    return json({error:"Could not approve withdrawal."},500);
  }
}

if (
  path === "/api/admin/withdrawals/reject" &&
  request.method === "POST"
) {
  try {
    const access = await requireAdmin(request, db);
    if (!access.authorized) return access.response;

    let body;
    try {
      body = await request.json();
    } catch {
      return json({error:"Invalid request body."},400);
    }

    const withdrawalId = Number(body.withdrawalId);
    const reason = String(body.reason || "").trim();

    if (!Number.isSafeInteger(withdrawalId) || withdrawalId < 1) {
      return json({error:"A valid withdrawal ID is required."},400);
    }

    if (reason.length < 5 || reason.length > 500) {
      return json({error:"Rejection reason must contain 5 to 500 characters."},400);
    }

    const now = new Date().toISOString();

    const result = await db.prepare(`
      UPDATE company_withdrawals
      SET status = 'rejected',
          rejection_reason = ?,
          reviewed_by = ?,
          reviewed_at = ?
      WHERE id = ? AND status = 'pending'
    `).bind(reason,access.user.email,now,withdrawalId).run();

    if (!result.meta || result.meta.changes !== 1) {
      return json({
        error:"Withdrawal not found or no longer pending. Refresh and try again."
      },409);
    }

    const withdrawal = await db.prepare(`
      SELECT id, company_id, amount_minor, currency, status,
             rejection_reason, reviewed_by, reviewed_at
      FROM company_withdrawals
      WHERE id = ?
    `).bind(withdrawalId).first();

    await logActivity(
      db,
      access.user.email,
      null,
      "company_withdrawal_rejected",
      "Withdrawal request #" + withdrawalId + " rejected: " + reason
    );

    return json({
      ok:true,
      message:"Withdrawal rejected. Reserved funds have been released back to the company wallet.",
      withdrawal
    });
  } catch (error) {
    console.error("Admin withdrawal rejection failed:",error);
    return json({error:"Could not reject withdrawal."},500);
  }
}

if (path === "/api/admin/users" && request.method === "GET") {
    try {
      const access = await requireAdmin(request, db);
      if (!access.authorized) return access.response;

      const result = await db.prepare(
        "SELECT email, role, status, created_at, last_login FROM users ORDER BY created_at DESC LIMIT 200"
      ).all();

      return json({
        ok:true,
        users:result.results || [],
        count:(result.results || []).length
      });
    } catch (error) {
      console.error(error);
      return json({error:"Could not retrieve users."},500);
    }
  }

  if (path === "/api/admin/users/suspend" && request.method === "POST") {
  try {
    const access = await requireAdmin(request, db);
    if (!access.authorized) return access.response;

    const body = await request.json();
    const email = typeof body.email === "string"
      ? body.email.trim().toLowerCase()
      : "";

    if (!email) return json({error:"User email is required."},400);

    const target = await db.prepare(
      "SELECT email, role FROM users WHERE email = ?"
    ).bind(email).first();

    if (!target) return json({error:"User not found."},404);

    if (target.role === "admin") {
      return json({error:"Administrator accounts cannot be suspended."},403);
    }

    await db.prepare(
      "UPDATE users SET status = 'suspended' WHERE email = ?"
    ).bind(email).run();

    await db.prepare(
      "DELETE FROM sessions WHERE email = ?"
    ).bind(email).run();

      await logActivity(db, access.user.email, email, "user_suspended", "Administrator suspended user account");
    return json({ok:true,message:"User account suspended."});
  } catch (error) {
    console.error(error);
    return json({error:"Could not suspend account."},500);
  }
}

if (path === "/api/admin/users/unsuspend" && request.method === "POST") {
  try {
    const access = await requireAdmin(request, db);
    if (!access.authorized) return access.response;

    const body = await request.json();
    const email = typeof body.email === "string"
      ? body.email.trim().toLowerCase()
      : "";

    if (!email) return json({error:"User email is required."},400);

    const result = await db.prepare(
      "UPDATE users SET status = 'active' WHERE email = ? AND status = 'suspended'"
    ).bind(email).run();

    if (!result.meta || result.meta.changes === 0) {
      return json({error:"Suspended user not found or account is already active."},404);
    }

      await logActivity(db, access.user.email, email, "user_reactivated", "Administrator reactivated user account");
    return json({ok:true,message:"User account reactivated."});
  } catch (error) {
    console.error(error);
    return json({error:"Could not reactivate account."},500);
  }
}

if (path === "/api/admin/activity" && request.method === "GET") {
  try {
    const access = await requireAdmin(request, db);
    if (!access.authorized) return access.response;

    const result = await db.prepare(
      "SELECT id, actor_email, target_email, event_type, details, created_at FROM activity_logs ORDER BY created_at DESC, id DESC LIMIT 100"
    ).all();

    return json({
      ok:true,
      activities:result.results || [],
      count:(result.results || []).length
    });
  } catch (error) {
    console.error(error);
    return json({error:"Could not retrieve activity logs."},500);
  }
}

if (path === "/api/admin/me" && request.method === "GET") {
    try {
      const access = await requireAdmin(request, db);
      if (!access.authorized) return access.response;

      return json({
        ok:true,
        admin:{
          email:access.user.email,
          role:access.user.role
        }
      });
    } catch (error) {
      console.error(error);
      return json({error:"Admin verification failed."},500);
    }
  }

  if (path === "/api/company/me" && request.method === "GET") {
    try {
      const user = await getUser(request, db);

      if (!user || user.role !== "company") {
        return json({error:"Company account access required."},403);
      }

      const result = await db.prepare(
        `SELECT id, legal_name, display_name, registration_number,
                country_code, base_currency, website, contact_phone,
                verification_status, rejection_reason, created_at
         FROM companies
         WHERE owner_email = ?`
      ).bind(user.email).first();

      if (!result) {
        return json({error:"Company profile not found."},404);
      }

      if (result.verification_status !== "approved") {
        const messages = {
          pending: "Your company application is awaiting administrator approval.",
          rejected: "Your company application was rejected. Please contact support.",
          suspended: "Your company account is suspended. Please contact support."
        };

        return json({
          error: messages[result.verification_status] || "Your company account is not approved."
        },403);
      }

      return json({
        ok:true,
        company:result
      });
    } catch (error) {
      console.error("Company profile retrieval failed:",error);
      return json({error:"Could not retrieve company profile."},500);
    }
  }

  if (path === "/api/company/wallets" && request.method === "GET") {
try {
const user = await getUser(request, db);

if (!user || user.role !== "company") {
return json({error:"Company account access required."},403);
}

const company = await db.prepare(
`SELECT id, verification_status
FROM companies
WHERE owner_email = ?`
).bind(user.email).first();

if (!company) {
return json({error:"Company profile not found."},404);
}

if (company.verification_status !== "approved") {
return json({error:"Your company account is not approved."},403);
}

const result = await db.prepare(
`SELECT id, currency, available_balance_minor,
reserved_balance_minor, created_at, updated_at
FROM company_wallets
WHERE company_id = ?
ORDER BY currency ASC`
).bind(company.id).all();

const wallets = (result.results || []).map(wallet => {
const currencyInfo = getCurrency(wallet.currency);

return {
...wallet,
minorUnits: currencyInfo ? currencyInfo.minorUnits : null
};
});

return json({
ok:true,
wallets,
count:wallets.length
});
} catch (error) {
console.error("Company wallet retrieval failed:",error);
return json({error:"Could not retrieve company wallets."},500);
}
}


if (
  path === "/api/company/withdrawals" &&
  request.method === "GET"
) {
  try {
    const user = await getUser(request, db);

    if (!user || user.role !== "company") {
      return json({error:"Company account access required."},403);
    }

    const company = await db.prepare(
      "SELECT id, verification_status FROM companies WHERE owner_email = ?"
    ).bind(user.email).first();

    if (!company) {
      return json({error:"Company profile not found."},404);
    }

    if (company.verification_status !== "approved") {
      return json({error:"Your company account is not approved."},403);
    }

    const result = await db.prepare(
      `SELECT id, wallet_id, amount_minor, currency, status,
              request_note, rejection_reason, failure_reason,
              requested_at, reviewed_at, processed_at
       FROM company_withdrawals
       WHERE company_id = ?
       ORDER BY requested_at DESC
       LIMIT 100`
    ).bind(company.id).all();

    return json({
      ok:true,
      withdrawals:result.results || []
    });
  } catch (error) {
    console.error("Company withdrawal history failed:",error);
    return json({error:"Could not retrieve withdrawal history."},500);
  }
}

if (
  path === "/api/company/withdrawals" &&
  request.method === "POST"
) {
  try {
    const user = await getUser(request, db);

    if (!user || user.role !== "company") {
      return json({error:"Company account access required."},403);
    }

    const company = await db.prepare(
      "SELECT id, verification_status FROM companies WHERE owner_email = ?"
    ).bind(user.email).first();

    if (!company) {
      return json({error:"Company profile not found."},404);
    }

    if (company.verification_status !== "approved") {
      return json({error:"Your company account is not approved."},403);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json({error:"Invalid request body."},400);
    }

    const walletId = Number(body.walletId);
    const currency = String(body.currency || "").trim().toUpperCase();
    const amountMinor = parseMoneyToMinorUnits(body.amount, currency);
    const requestNote = String(body.requestNote || "").trim();
    const idempotencyKey = String(body.idempotencyKey || "").trim();

    if (!Number.isSafeInteger(walletId) || walletId <= 0) {
      return json({error:"Select a valid company wallet."},400);
    }

    if (amountMinor === null) {
      return json({error:"Enter a valid positive withdrawal amount."},400);
    }

    if (requestNote.length > 500) {
      return json({error:"The withdrawal note cannot exceed 500 characters."},400);
    }

    if (!/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)) {
      return json({error:"A valid withdrawal request key is required."},400);
    }

    const wallet = await db.prepare(
      `SELECT id, currency, available_balance_minor
       FROM company_wallets
       WHERE id = ? AND company_id = ?`
    ).bind(walletId, company.id).first();

    if (!wallet) {
      return json({error:"Company wallet not found."},404);
    }

    if (wallet.currency !== currency) {
      return json({error:"The selected wallet currency does not match."},400);
    }

    const existing = await db.prepare(
      `SELECT id, company_id, wallet_id, amount_minor, currency, status,
              requested_at
       FROM company_withdrawals
       WHERE idempotency_key = ?`
    ).bind(idempotencyKey).first();

    if (existing) {
      if (
        existing.company_id !== company.id ||
        existing.wallet_id !== walletId ||
        existing.amount_minor !== amountMinor ||
        existing.currency !== currency
      ) {
        return json({error:"This request key was already used for different details."},409);
      }

      return json({
        ok:true,
        duplicate:true,
        withdrawal:existing
      });
    }

    if (wallet.available_balance_minor < amountMinor) {
      return json({error:"Insufficient available wallet funds."},400);
    }

    const now = new Date().toISOString();

    await db.prepare(
      `INSERT INTO company_withdrawals (
        company_id, wallet_id, amount_minor, currency,
        status, idempotency_key, request_note, requested_at
      ) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`
    ).bind(
      company.id,
      walletId,
      amountMinor,
      currency,
      idempotencyKey,
      requestNote || null,
      now
    ).run();

    const withdrawal = await db.prepare(
      `SELECT id, wallet_id, amount_minor, currency, status,
              request_note, requested_at
       FROM company_withdrawals
       WHERE idempotency_key = ? AND company_id = ?`
    ).bind(idempotencyKey, company.id).first();

    if (!withdrawal) {
      throw new Error("Withdrawal record could not be retrieved after insertion.");
    }

    return json({
      ok:true,
      message:"Withdrawal request submitted. Funds have been reserved pending administrator review.",
      withdrawal
    },201);
  } catch (error) {
    console.error("Company withdrawal request failed:",error);

    if (String(error.message || "").toLowerCase().includes("unique")) {
      return json({error:"This withdrawal request key has already been used. Refresh your withdrawal history."},409);
    }

    if (
      String(error.message || "").toLowerCase().includes("withdrawal") ||
      String(error.message || "").toLowerCase().includes("balance")
    ) {
      return json({error:"The withdrawal could not be completed. Check your available balance and try again."},400);
    }

    return json({error:"Could not submit the withdrawal request."},500);
  }
}

if (path === "/api/me" && request.method === "GET") {
        try {
            const user = await getUser(request,db);
            if (!user) return json({authenticated:false},401);
            return json({authenticated:true,user});
        } catch (error) {
            console.error(error);
            return json({error:"Session check failed."},500);
        }
    }

    if (path === "/api/logout" && request.method === "POST") {
        try {
            const value = cookie(request);

            if (value) {
              const sessionHash = await digest(value);
              const session = await db.prepare(
                "SELECT email FROM sessions WHERE token_hash = ?"
              ).bind(sessionHash).first();
              if (session) await logActivity(db, session.email, session.email, "logout_success", "User signed out");
            }
            if (value) {
                await db.prepare(
                    "DELETE FROM sessions WHERE token_hash = ?"
                ).bind(await digest(value)).run();
            }
            return json({ok:true,message:"Signed out."},200,{
                "Set-Cookie":"everreach_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0"
            });
        } catch (error) {
            console.error(error);
            return json({error:"Logout failed."},500);
        }
    }


if (path === "/api/admin/paypal/test" && request.method === "GET") {
const access = await requireAdmin(request, db);
if (!access.authorized) return access.response;

const clientId = env.PAYPAL_CLIENT_ID;
const clientSecret = env.PAYPAL_CLIENT_SECRET;
const environment = String(env.PAYPAL_ENVIRONMENT || "live").toLowerCase();

if (!clientId || !clientSecret) {
return json({connected:false,error:"PayPal credentials are missing."},500);
}

let paypalBase;

if (environment === "live") {
paypalBase = "https://api-m.paypal.com";
} else if (environment === "sandbox") {
paypalBase = "https://api-m.sandbox.paypal.com";
} else {
return json({connected:false,error:"Invalid PayPal environment."},500);
}

try {
const credentials = btoa(clientId + ":" + clientSecret);

const response = await fetch(paypalBase + "/v1/oauth2/token", {
method:"POST",
headers:{
"Authorization":"Basic " + credentials,
"Content-Type":"application/x-www-form-urlencoded"
},
body:"grant_type=client_credentials"
});

if (!response.ok) {
await logActivity(db, access.user.email, access.user.email, "paypal_connection_failed", "PayPal OAuth authentication failed");
return json({
connected:false,
environment,
error:"PayPal did not accept the API credentials."
},502);
}

const data = await response.json();

if (!data.access_token) {
return json({connected:false,error:"PayPal returned an invalid authentication response."},502);
}

await logActivity(db, access.user.email, access.user.email, "paypal_connection_success", "PayPal API credentials verified");

return json({
connected:true,
environment,
message:"PayPal connection successful. No payment was made."
});

} catch (error) {
console.error("PayPal connection test failed:", error);
return json({connected:false,error:"Could not connect to PayPal."},502);
}
}



if (path === "/api/company/campaign-media/upload" && request.method === "POST") {
  try {
    const user = await getUser(request, db);

    if (!user || user.role !== "company") {
      return json({error:"Company account access required."},403);
    }

    const company = await db.prepare(
      "SELECT id, verification_status FROM companies WHERE owner_email = ?"
    ).bind(user.email).first();

    if (!company) {
      return json({error:"Company profile not found."},404);
    }

    if (company.verification_status !== "approved") {
      return json({error:"Your company account is not approved."},403);
    }

    if (!env.CLOUDINARY_CLOUD_NAME ||
        !env.CLOUDINARY_API_KEY ||
        !env.CLOUDINARY_API_SECRET) {
      return json({error:"Image storage is not configured."},503);
    }

    if (!(request.headers.get("Content-Type") || "").includes("multipart/form-data")) {
      return json({error:"Send the image as multipart form data."},400);
    }

    const form = await request.formData();
    const file = form.get("file");

    if (!file || typeof file.arrayBuffer !== "function") {
      return json({error:"Image file is required."},400);
    }

    if (file.size < 1 || file.size > 5 * 1024 * 1024) {
      return json({error:"Image must be no larger than 5 MB."},413);
    }

    if (file.type !== "image/png" && file.type !== "image/jpeg") {
      return json({error:"Only PNG and JPEG images are allowed."},400);
    }

    const bytes = new Uint8Array(await file.slice(0,8).arrayBuffer());
    const isPng = bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 &&
      bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a &&
      bytes[6] === 0x1a && bytes[7] === 0x0a;

    const isJpeg = bytes.length >= 3 &&
      bytes[0] === 0xff && bytes[1] === 0xd8 &&
      bytes[2] === 0xff;

    if (!isPng && !isJpeg) {
      return json({error:"The uploaded file is not a valid PNG or JPEG image."},400);
    }

    if ((isPng && file.type !== "image/png") ||
        (isJpeg && file.type !== "image/jpeg")) {
      return json({error:"Image file type does not match its contents."},400);
    }

    const cloudName = env.CLOUDINARY_CLOUD_NAME;
    const timestamp = Math.floor(Date.now() / 1000);
    const folder = "everreach/campaign-media";
    const publicId = `${company.id}_${token()}`;

    const signatureInput =
      `folder=${folder}&public_id=${publicId}&timestamp=${timestamp}` +
      env.CLOUDINARY_API_SECRET;

    const signatureBytes = await crypto.subtle.digest(
      "SHA-1",
      new TextEncoder().encode(signatureInput)
    );

    const signature = Array.from(new Uint8Array(signatureBytes))
      .map(b => b.toString(16).padStart(2,"0"))
      .join("");

    const uploadForm = new FormData();
    uploadForm.append("file",file,"campaign-image");
    uploadForm.append("api_key",env.CLOUDINARY_API_KEY);
    uploadForm.append("timestamp",String(timestamp));
    uploadForm.append("folder",folder);
    uploadForm.append("public_id",publicId);
    uploadForm.append("signature",signature);

    const uploadResponse = await fetch(
      `https://api.cloudinary.com/v1_1/${cloudName}/image/upload`,
      {method:"POST",body:uploadForm}
    );

    const uploaded = await uploadResponse.json().catch(() => ({}));

    if (!uploadResponse.ok || !uploaded.secure_url) {
      console.error("Cloudinary upload failed.",uploaded.error || uploadResponse.status);
      return json({error:"Image upload failed. Please try again."},502);
    }

    await logActivity(
      db,user.email,user.email,
      "campaign_media_uploaded",
      publicId
    );

    return json({
      ok:true,
      url:uploaded.secure_url,
      publicId:uploaded.public_id,
      format:uploaded.format
    });
  } catch (error) {
    console.error("Campaign media upload failed.",error);
    return json({error:"Could not upload campaign image."},500);
  }
}

if (path === "/api/company/advertising-media/upload" && request.method === "POST") {
  try {
    const user = await getUser(request, db);

    if (!user || user.role !== "company") {
      return json({error:"Company account access required."},403);
    }

    const company = await db.prepare(
      "SELECT id, verification_status FROM companies WHERE owner_email = ?"
    ).bind(user.email).first();

    if (!company) {
      return json({error:"Company profile not found."},404);
    }

    if (company.verification_status !== "approved") {
      return json({error:"Your company account is not approved."},403);
    }

    if (!env.CLOUDINARY_CLOUD_NAME ||
        !env.CLOUDINARY_API_KEY ||
        !env.CLOUDINARY_API_SECRET) {
      return json({error:"Image storage is not configured."},503);
    }

    if (!(request.headers.get("Content-Type") || "").includes("multipart/form-data")) {
      return json({error:"Send the image as multipart form data."},400);
    }

    const form = await request.formData();
    const file = form.get("file");

    if (!file || typeof file.arrayBuffer !== "function") {
      return json({error:"Image file is required."},400);
    }

    if (file.size < 1 || file.size > 5 * 1024 * 1024) {
      return json({error:"Image must be no larger than 5 MB."},413);
    }

    if (file.type !== "image/png" && file.type !== "image/jpeg") {
      return json({error:"Only PNG and JPEG images are allowed."},400);
    }

    const bytes = new Uint8Array(await file.slice(0,8).arrayBuffer());
    const isPng = bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 &&
      bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a &&
      bytes[6] === 0x1a && bytes[7] === 0x0a;

    const isJpeg = bytes.length >= 3 &&
      bytes[0] === 0xff && bytes[1] === 0xd8 &&
      bytes[2] === 0xff;

    if (!isPng && !isJpeg) {
      return json({error:"The uploaded file is not a valid PNG or JPEG image."},400);
    }

    if ((isPng && file.type !== "image/png") ||
        (isJpeg && file.type !== "image/jpeg")) {
      return json({error:"Image file type does not match its contents."},400);
    }

    const cloudName = env.CLOUDINARY_CLOUD_NAME;
    const timestamp = Math.floor(Date.now() / 1000);
    const folder = "everreach/advertising-media";
    const publicId = `${company.id}_${token()}`;

    const signatureInput =
      `folder=${folder}&public_id=${publicId}&timestamp=${timestamp}` +
      env.CLOUDINARY_API_SECRET;

    const signatureBytes = await crypto.subtle.digest(
      "SHA-1",
      new TextEncoder().encode(signatureInput)
    );

    const signature = Array.from(new Uint8Array(signatureBytes))
      .map(b => b.toString(16).padStart(2,"0"))
      .join("");

    const uploadForm = new FormData();
    uploadForm.append("file",file,"advertisement-image");
    uploadForm.append("api_key",env.CLOUDINARY_API_KEY);
    uploadForm.append("timestamp",String(timestamp));
    uploadForm.append("folder",folder);
    uploadForm.append("public_id",publicId);
    uploadForm.append("signature",signature);

    const uploadResponse = await fetch(
      `https://api.cloudinary.com/v1_1/${cloudName}/image/upload`,
      {method:"POST",body:uploadForm}
    );

    const uploaded = await uploadResponse.json().catch(() => ({}));

    if (!uploadResponse.ok || !uploaded.secure_url) {
      console.error("Cloudinary upload failed.",uploaded.error || uploadResponse.status);
      return json({error:"Image upload failed. Please try again."},502);
    }

    await logActivity(
      db,user.email,user.email,
      "advertising_media_uploaded",
      publicId
    );

    return json({
      ok:true,
      url:uploaded.secure_url,
      publicId:uploaded.public_id,
      format:uploaded.format
    });
  } catch (error) {
    console.error("Advertising media upload failed.",error);
    return json({error:"Could not upload advertisement image."},500);
  }
}


if (path === "/api/admin/advertising-packages" && request.method === "GET") {
 try {
  const access = await requireAdmin(request, db);
  if (!access.authorized) return access.response;

  const result = await db.prepare(
   "SELECT id, name, description, duration_days, price_minor, currency, is_active, created_at, updated_at FROM advertising_packages ORDER BY duration_days ASC, id ASC"
  ).all();

  return json({ok:true, packages:result.results || []});
 } catch (error) {
  console.error("Admin advertising package retrieval failed.", error);
  return json({error:"Could not retrieve advertising packages."},500);
 }
}

if (path === "/api/admin/advertising-packages" && request.method === "POST") {
 try {
  const access = await requireAdmin(request, db);
  if (!access.authorized) return access.response;

  const body = await request.json();
  const id = Number(body.id || 0);
  const name = String(body.name || "").trim();
  const description = String(body.description || "").trim();
  const durationDays = Number(body.durationDays);
  const priceUsd = Number(body.priceUsd);
  const isActive = body.isActive === true;

  if (!name || name.length > 60) {
   return json({error:"Package name is required and must be at most 60 characters."},400);
  }
  if (description.length > 500) {
   return json({error:"Package description must be at most 500 characters."},400);
  }
  if (!Number.isSafeInteger(durationDays) || durationDays < 1 || durationDays > 365) {
   return json({error:"Package duration must be between 1 and 365 days."},400);
  }
  if (!Number.isFinite(priceUsd) || priceUsd <= 0 || priceUsd > 1000000) {
   return json({error:"Enter a valid package price in USD."},400);
  }

  const priceMinor = Math.round(priceUsd * 100);
  if (!Number.isSafeInteger(priceMinor) || priceMinor <= 0) {
   return json({error:"Invalid package price."},400);
  }

  const now = new Date().toISOString();

  if (id > 0) {
   const existing = await db.prepare(
    "SELECT id FROM advertising_packages WHERE id = ?"
   ).bind(id).first();

   if (!existing) return json({error:"Advertising package not found."},404);

   await db.prepare(
    "UPDATE advertising_packages SET name = ?, description = ?, duration_days = ?, price_minor = ?, currency = 'USD', is_active = ?, updated_at = ? WHERE id = ?"
   ).bind(name, description || null, durationDays, priceMinor, isActive ? 1 : 0, now, id).run();
  } else {
   await db.prepare(
    "INSERT INTO advertising_packages (name, description, duration_days, price_minor, currency, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 'USD', ?, ?, ?)"
   ).bind(name, description || null, durationDays, priceMinor, isActive ? 1 : 0, now, now).run();
  }

  await logActivity(
   db,
   access.user.email,
   access.user.email,
   id > 0 ? "advertising_package_updated" : "advertising_package_created",
   name + " (" + durationDays + " days)"
  );

  return json({ok:true, message:"Advertising package saved successfully."});
 } catch (error) {
  console.error("Admin advertising package save failed.", error);
  return json({error:"Could not save advertising package."},500);
 }
}


if (path === "/api/admin/advertisements/review" && request.method === "GET") {
    try {
        const access = await requireAdmin(request, db);
        if (!access.authorized) return access.response;

        const result = await db.prepare(
            "SELECT a.id, a.title, a.category, a.target_location, a.description, a.image_url, a.cta_label, a.submitted_at, c.display_name, c.legal_name, c.owner_email, pkg.name AS package_name, pkg.duration_days, pay.amount_minor, pay.currency, pay.captured_at FROM advertisements a JOIN companies c ON c.id = a.company_id JOIN advertising_packages pkg ON pkg.id = a.package_id JOIN advertising_payments pay ON pay.id = (SELECT MAX(p2.id) FROM advertising_payments p2 WHERE p2.advertisement_id = a.id AND p2.company_id = a.company_id AND p2.package_id = a.package_id AND p2.status = 'captured') WHERE a.status = 'pending_review' ORDER BY a.submitted_at ASC LIMIT 200"
        ).all();

        return json({ok:true, advertisements:result.results || []});
    } catch (error) {
        console.error("Admin advertisement review retrieval failed.", error);
        return json({error:"Could not retrieve advertisements for review."},500);
    }
}

if (path === "/api/admin/advertising-payments" && request.method === "GET") {
    try {
        const access = await requireAdmin(request, db);
        if (!access.authorized) return access.response;

        const result = await db.prepare(
            "SELECT pay.id, pay.advertisement_id, pay.company_id, pay.package_id, pay.provider, pay.currency, pay.amount_minor, pay.status, pay.created_at, pay.updated_at, pay.captured_at, a.title AS advertisement_title, c.display_name, c.legal_name, c.owner_email, pkg.name AS package_name, pkg.duration_days FROM advertising_payments pay JOIN advertisements a ON a.id = pay.advertisement_id JOIN companies c ON c.id = pay.company_id JOIN advertising_packages pkg ON pkg.id = pay.package_id ORDER BY pay.created_at DESC LIMIT 200"
        ).all();

        return json({ok:true, payments:result.results || []});
    } catch (error) {
        console.error("Admin advertising payment retrieval failed.", error);
        return json({error:"Could not retrieve advertising payments."},500);
    }
}

if (path === "/api/admin/advertisements/review" && request.method === "POST") {
    try {
        const access = await requireAdmin(request, db);
        if (!access.authorized) return access.response;

        const body = await request.json();
        const advertisementId = Number(body.advertisementId);
        const decision = String(body.decision || "").trim().toLowerCase();
        const rejectionReason = typeof body.rejectionReason === "string"
            ? body.rejectionReason.trim()
            : "";

        if (!Number.isSafeInteger(advertisementId) || advertisementId <= 0) {
            return json({error:"A valid advertisement ID is required."},400);
        }

        if (!["approve","reject"].includes(decision)) {
            return json({error:"Choose approve or reject."},400);
        }

        if (decision === "reject" && (!rejectionReason || rejectionReason.length > 500)) {
            return json({error:"A rejection reason is required and must be at most 500 characters."},400);
        }

        const advertisement = await db.prepare(
            "SELECT a.id, a.company_id, a.package_id, a.status, pkg.duration_days, (SELECT COUNT(*) FROM advertising_payments pay WHERE pay.advertisement_id = a.id AND pay.company_id = a.company_id AND pay.package_id = a.package_id AND pay.status = 'captured') AS captured_count FROM advertisements a JOIN advertising_packages pkg ON pkg.id = a.package_id WHERE a.id = ?"
        ).bind(advertisementId).first();

        if (!advertisement) return json({error:"Advertisement not found."},404);
        if (advertisement.status !== "pending_review") {
            return json({error:"This advertisement is not waiting for review."},409);
        }
        if (Number(advertisement.captured_count) < 1) {
            return json({error:"A verified advertising package payment is required before review."},409);
        }

        const now = new Date().toISOString();

        if (decision === "approve") {
            const endDate = new Date(Date.now() + Number(advertisement.duration_days) * 86400000).toISOString();

            const result = await db.prepare(
                "UPDATE advertisements SET status = 'approved', approved_at = ?, starts_at = ?, ends_at = ?, rejection_reason = NULL, updated_at = ? WHERE id = ? AND status = 'pending_review' AND EXISTS (SELECT 1 FROM advertising_payments pay WHERE pay.advertisement_id = advertisements.id AND pay.company_id = advertisements.company_id AND pay.package_id = advertisements.package_id AND pay.status = 'captured')"
            ).bind(now, now, endDate, now, advertisementId).run();

            if (!result.meta || result.meta.changes !== 1) {
                return json({error:"Advertisement approval could not be completed. Please refresh and try again."},409);
            }
        } else {
            const result = await db.prepare(
                "UPDATE advertisements SET status = 'rejected', rejection_reason = ?, updated_at = ? WHERE id = ? AND status = 'pending_review' AND EXISTS (SELECT 1 FROM advertising_payments pay WHERE pay.advertisement_id = advertisements.id AND pay.company_id = advertisements.company_id AND pay.package_id = advertisements.package_id AND pay.status = 'captured')"
            ).bind(rejectionReason, now, advertisementId).run();

            if (!result.meta || result.meta.changes !== 1) {
                return json({error:"Advertisement rejection could not be completed. Please refresh and try again."},409);
            }
        }

        await logActivity(
            db,
            access.user.email,
            String(advertisementId),
            decision === "approve" ? "advertisement_approved" : "advertisement_rejected",
            decision === "approve"
                ? "Administrator approved a paid advertisement."
                : "Administrator rejected a paid advertisement: " + rejectionReason
        );

        return json({
            ok:true,
            message:decision === "approve"
                ? "Advertisement approved. Its advertising period has now started."
                : "Advertisement rejected. The company can see the rejection reason."
        });
    } catch (error) {
        console.error("Admin advertisement review action failed.", error);
        return json({error:"Could not complete the advertisement review."},500);
    }
}

if (path === "/api/company/advertising-packages" && request.method === "GET") {
 try {
  const user = await getUser(request, db);
  if (!user || user.role !== "company") {
   return json({error:"Company account access required."},403);
  }

  const company = await db.prepare(
   "SELECT id, verification_status FROM companies WHERE owner_email = ?"
  ).bind(user.email).first();

  if (!company) return json({error:"Company profile not found."},404);
  if (company.verification_status !== "approved") {
   return json({error:"Your company account is not approved."},403);
  }

  const result = await db.prepare(
   "SELECT id, name, description, duration_days, price_minor, currency FROM advertising_packages WHERE is_active = 1 ORDER BY duration_days ASC, id ASC"
  ).all();

  return json({ok:true, packages:result.results || []});
 } catch (error) {
  console.error("Advertising package retrieval failed.",error);
  return json({error:"Could not retrieve advertising packages."},500);
 }
}

if (path === "/api/company/advertisements" && request.method === "GET") {
  try {
    const user = await getUser(request, db);
    if (!user || user.role !== "company") {
      return json({error:"Company account access required."},403);
    }

    const company = await db.prepare(
      "SELECT id, verification_status FROM companies WHERE owner_email = ?"
    ).bind(user.email).first();

    if (!company) return json({error:"Company profile not found."},404);
    if (company.verification_status !== "approved") {
      return json({error:"Your company account is not approved."},403);
    }

    const result = await db.prepare(
      "SELECT id, title, category, target_location, description, image_url, image_public_id, destination_url, cta_label, compliance_confirmed, status, package_id, rejection_reason, submitted_at, approved_at, starts_at, ends_at, created_at, updated_at FROM advertisements WHERE company_id = ? ORDER BY updated_at DESC LIMIT 100"
    ).bind(company.id).all();

    return json({ok:true, advertisements:result.results || []});
  } catch (error) {
    console.error("Company advertisement retrieval failed.",error);
    return json({error:"Could not retrieve advertisements."},500);
  }
}

if (path === "/api/company/advertisements" && request.method === "POST") {
  try {
    const user = await getUser(request, db);
    if (!user || user.role !== "company") {
      return json({error:"Company account access required."},403);
    }

    const company = await db.prepare(
      "SELECT id, verification_status FROM companies WHERE owner_email = ?"
    ).bind(user.email).first();

    if (!company) return json({error:"Company profile not found."},404);
    if (company.verification_status !== "approved") {
      return json({error:"Your company account is not approved."},403);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json({error:"Invalid request body."},400);
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return json({error:"Invalid advertisement details."},400);
    }

    const optionalText = value => {
      if (value === undefined || value === null) return null;
      const result = String(value).trim();
      return result || null;
    };

    const title = optionalText(body.title);
    const category = optionalText(body.category);
    const targetLocation = optionalText(body.targetLocation) || "All Locations";
    const description = optionalText(body.description);
    const imageUrl = optionalText(body.imageUrl);
    const imagePublicId = optionalText(body.imagePublicId);
    const destinationUrl = optionalText(body.destinationUrl);
    const ctaLabel = optionalText(body.ctaLabel);
    const complianceConfirmed = body.complianceConfirmed === true ? 1 : 0;

    if (title && title.length > 60) {
      return json({error:"Advertisement title must not exceed 60 characters."},400);
    }
    if (description && description.length > 150) {
      return json({error:"Advertisement description must not exceed 150 characters."},400);
    }
    if (category && category.length > 60) {
      return json({error:"Advertisement category is too long."},400);
    }
    if (targetLocation.length > 100) {
      return json({error:"Target location is too long."},400);
    }

    const allowedCtas = ["Shop Now","Learn More","Chat on WhatsApp","Contact Us","Book Now"];
    if (ctaLabel && !allowedCtas.includes(ctaLabel)) {
      return json({error:"Select a valid advertisement button."},400);
    }

    if (destinationUrl) {
      if (destinationUrl.length > 2048) {
        return json({error:"Destination URL is too long."},400);
      }
      try {
        const parsed = new URL(destinationUrl);
        if (parsed.protocol !== "https:" || !parsed.hostname ||
            parsed.username || parsed.password) {
          return json({error:"Destination URL must be a valid HTTPS link."},400);
        }
      } catch {
        return json({error:"Enter a valid HTTPS destination URL."},400);
      }
    }

    if ((imageUrl && !imagePublicId) || (!imageUrl && imagePublicId)) {
      return json({error:"Advertisement image details are incomplete."},400);
    }

    if (imageUrl && imagePublicId) {
      try {
        const parsedImage = new URL(imageUrl);
        const expectedPath = `/${env.CLOUDINARY_CLOUD_NAME}/image/upload/`;
        const expectedPublicId = `everreach/advertising-media/${company.id}_`;
        if (
          parsedImage.protocol !== "https:" ||
          parsedImage.hostname !== "res.cloudinary.com" ||
          !parsedImage.pathname.includes(expectedPath) ||
          !imagePublicId.startsWith(expectedPublicId)
        ) {
          return json({error:"The advertisement image is not a valid company upload."},400);
        }
      } catch {
        return json({error:"Enter a valid advertisement image."},400);
      }
    }

    const now = new Date().toISOString();
    const advertisementId = body.id === undefined || body.id === null || body.id === ""
      ? null : Number(body.id);

    if (advertisementId !== null &&
        (!Number.isSafeInteger(advertisementId) || advertisementId < 1)) {
      return json({error:"Invalid advertisement ID."},400);
    }

    let id;

    if (advertisementId !== null) {
      const result = await db.prepare(
        "UPDATE advertisements SET title = ?, category = ?, target_location = ?, description = ?, image_url = ?, image_public_id = ?, destination_url = ?, cta_label = ?, compliance_confirmed = ?, updated_at = ? WHERE id = ? AND company_id = ? AND status = 'draft'"
      ).bind(
        title, category, targetLocation, description, imageUrl,
        imagePublicId, destinationUrl, ctaLabel, complianceConfirmed,
        now, advertisementId, company.id
      ).run();

      if (!result.meta || result.meta.changes !== 1) {
        return json({error:"Draft not found or it can no longer be edited."},404);
      }
      id = advertisementId;
    } else {
      const result = await db.prepare(
        "INSERT INTO advertisements (company_id, title, category, target_location, description, image_url, image_public_id, destination_url, cta_label, compliance_confirmed, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)"
      ).bind(
        company.id, title, category, targetLocation, description,
        imageUrl, imagePublicId, destinationUrl, ctaLabel,
        complianceConfirmed, now, now
      ).run();

      id = result.meta && result.meta.last_row_id;
      if (!Number.isSafeInteger(id)) {
        return json({error:"Advertisement may have been saved, but its confirmation could not be retrieved. Refresh your list before retrying."},500);
      }
    }

    const advertisement = await db.prepare(
      "SELECT id, title, category, target_location, description, image_url, image_public_id, destination_url, cta_label, compliance_confirmed, status, created_at, updated_at FROM advertisements WHERE id = ? AND company_id = ?"
    ).bind(id, company.id).first();

    await logActivity(
      db, user.email, user.email, "advertisement_draft_saved", String(id)
    );

    return json({
      ok:true,
      message:"Advertisement saved as a free draft. No payment has been made and it has not been submitted for approval.",
      advertisement
    }, advertisementId === null ? 201 : 200);

  } catch (error) {
    console.error("Company advertisement draft saving failed.",error);
    return json({error:"Could not save the advertisement draft."},500);
  }
}


if (path === "/api/company/advertisements/checkout" && request.method === "POST") {
  try {
    const user = await getUser(request, db);
    if (!user || user.role !== "company") {
      return json({error:"Company account access required."},403);
    }

    const company = await db.prepare(
      "SELECT id, verification_status FROM companies WHERE owner_email = ?"
    ).bind(user.email).first();

    if (!company || company.verification_status !== "approved") {
      return json({error:"An approved company account is required."},403);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json({error:"Invalid request body."},400);
    }

    const advertisementId = Number(body && body.advertisementId);
    const packageId = Number(body && body.packageId);

    if (!Number.isSafeInteger(advertisementId) || advertisementId <= 0 ||
        !Number.isSafeInteger(packageId) || packageId <= 0) {
      return json({error:"Invalid advertisement or package reference."},400);
    }

    const advertisement = await db.prepare(
      "SELECT id, title, category, description, image_url, destination_url, cta_label, compliance_confirmed, status, package_id FROM advertisements WHERE id = ? AND company_id = ?"
    ).bind(advertisementId, company.id).first();

    if (!advertisement) {
      return json({error:"Advertisement not found."},404);
    }

    if (advertisement.status !== "draft" && advertisement.status !== "pending_payment") {
      return json({error:"This advertisement cannot enter checkout."},409);
    }

    if (!advertisement.title || !advertisement.category ||
        !advertisement.description || !advertisement.image_url ||
        !advertisement.destination_url || !advertisement.cta_label ||
        Number(advertisement.compliance_confirmed) !== 1) {
      return json({error:"Complete all advertisement details and confirm compliance before payment."},400);
    }

    const pkg = await db.prepare(
      "SELECT id, name, duration_days, price_minor, currency FROM advertising_packages WHERE id = ? AND is_active = 1"
    ).bind(packageId).first();

    if (!pkg) {
      return json({error:"This advertising package is no longer available."},404);
    }

    const amountMinor = Number(pkg.price_minor);
    const durationDays = Number(pkg.duration_days);

    if (pkg.currency !== "USD" ||
        !Number.isSafeInteger(amountMinor) || amountMinor <= 0 ||
        !Number.isSafeInteger(durationDays) || durationDays <= 0) {
      return json({error:"The selected advertising package has invalid USD pricing or duration."},409);
    }

    const amount = (amountMinor / 100).toFixed(2);
    const customId = "ad:" + advertisementId + ":package:" + packageId;

    let payment = await db.prepare(
      "SELECT id, status, provider_order_id, idempotency_key, amount_minor, package_id FROM advertising_payments WHERE advertisement_id = ? AND company_id = ? AND package_id = ? ORDER BY id DESC LIMIT 1"
    ).bind(advertisementId, company.id, packageId).first();

    if (payment && Number(payment.amount_minor) !== amountMinor) {
      return json({error:"The saved advertising payment amount does not match the current package price. Contact support."},409);
    }

    if (payment && payment.status === "captured") {
      return json({error:"This advertising package has already been paid."},409);
    }

    if (payment && payment.status !== "order_created" && payment.status !== "failed") {
      return json({error:"This advertising payment cannot be restarted. Contact support."},409);
    }

    const paypal = await getPayPalAccess(env);

    if (payment && payment.status === "order_created" && payment.provider_order_id) {
      const existingResponse = await fetch(
        paypal.base + "/v2/checkout/orders/" + encodeURIComponent(payment.provider_order_id),
        {
          headers: {
            "Authorization":"Bearer " + paypal.accessToken,
            "Content-Type":"application/json"
          }
        }
      );

      const existingOrder = await existingResponse.json();
      const existingUnit = existingOrder.purchase_units && existingOrder.purchase_units[0];
      const existingAmount = existingUnit && existingUnit.amount;

      if (!existingResponse.ok || existingOrder.id !== payment.provider_order_id ||
          !existingUnit || String(existingUnit.custom_id || "") !== customId ||
          !existingAmount || existingAmount.currency_code !== "USD" ||
          existingAmount.value !== amount) {
        return json({error:"The existing advertising payment could not be safely verified. Contact support."},502);
      }

      if (existingOrder.status === "COMPLETED") {
        return json({ok:true, approved:true, orderId:existingOrder.id});
      }

      const existingApproval = (existingOrder.links || []).find(
        link => link.rel === "approve" || link.rel === "payer-action"
      );

      if (existingApproval && existingApproval.href) {
        return json({ok:true, approvalUrl:existingApproval.href, orderId:existingOrder.id});
      }

      if (existingOrder.status === "APPROVED") {
        return json({ok:true, approved:true, orderId:existingOrder.id});
      }

      return json({error:"The existing PayPal order cannot be resumed safely. Contact support."},409);
    }

    const now = new Date().toISOString();
    const idempotencyKey = "everreach-advertising-" + advertisementId + "-" + crypto.randomUUID();

    if (payment && payment.status === "failed") {
      await db.prepare(
        "UPDATE advertising_payments SET status = 'order_created', provider_order_id = NULL, provider_capture_id = NULL, idempotency_key = ?, updated_at = ? WHERE id = ? AND status = 'failed'"
      ).bind(idempotencyKey, now, payment.id).run();
    } else {
      await db.prepare(
        "INSERT INTO advertising_payments (advertisement_id, company_id, package_id, provider, currency, amount_minor, status, idempotency_key, created_at, updated_at) VALUES (?, ?, ?, 'paypal', 'USD', ?, 'order_created', ?, ?, ?)"
      ).bind(advertisementId, company.id, packageId, amountMinor, idempotencyKey, now, now).run();
    }

    await db.prepare(
      "UPDATE advertisements SET status = 'pending_payment', package_id = ?, updated_at = ? WHERE id = ? AND company_id = ? AND status IN ('draft','pending_payment')"
    ).bind(packageId, now, advertisementId, company.id).run();

    const origin = new URL(request.url).origin;
    const returnUrl = origin + "/company-advertising.html?paypal=return&advertisement_id=" + advertisementId;
    const cancelUrl = origin + "/company-advertising.html?paypal=cancel&advertisement_id=" + advertisementId;

    const orderResponse = await fetch(
      paypal.base + "/v2/checkout/orders",
      {
        method:"POST",
        headers: {
          "Authorization":"Bearer " + paypal.accessToken,
          "Content-Type":"application/json",
          "PayPal-Request-Id":idempotencyKey,
          "Prefer":"return=representation"
        },
        body:JSON.stringify({
          intent:"CAPTURE",
          purchase_units:[{
            reference_id:String(advertisementId),
            custom_id:customId,
            description:"EVERREACH advertising package - " + pkg.name,
            amount:{currency_code:"USD",value:amount}
          }],
          payment_source:{
            paypal:{
              experience_context:{
                return_url:returnUrl,
                cancel_url:cancelUrl,
                brand_name:"EVERREACH TECHNOLOGIES",
                landing_page:"GUEST_CHECKOUT",
                user_action:"PAY_NOW"
              }
            }
          }
        })
      }
    );

    const orderData = await orderResponse.json();

    if (!orderResponse.ok || !orderData.id) {
      await db.prepare(
        "UPDATE advertising_payments SET status = 'failed', updated_at = ? WHERE advertisement_id = ? AND company_id = ? AND package_id = ? AND idempotency_key = ? AND status = 'order_created'"
      ).bind(new Date().toISOString(), advertisementId, company.id, packageId, idempotencyKey).run();

      await db.prepare(
        "UPDATE advertisements SET status = 'draft', package_id = NULL, updated_at = ? WHERE id = ? AND company_id = ? AND status = 'pending_payment'"
      ).bind(new Date().toISOString(), advertisementId, company.id).run();

      console.error("Advertising PayPal order creation failed:", orderData.name || orderData.message || orderResponse.status);
      return json({error:"EVERREACH could not start the advertising payment. No payment was confirmed."},502);
    }

    await db.prepare(
      "UPDATE advertising_payments SET provider_order_id = ?, updated_at = ? WHERE advertisement_id = ? AND company_id = ? AND package_id = ? AND idempotency_key = ? AND status = 'order_created'"
    ).bind(orderData.id, new Date().toISOString(), advertisementId, company.id, packageId, idempotencyKey).run();

    const approval = (orderData.links || []).find(
      link => link.rel === "approve" || link.rel === "payer-action"
    );

    if (!approval || !approval.href) {
      return json({error:"The advertising payment was prepared but could not be opened. Contact support."},502);
    }

    return json({ok:true, approvalUrl:approval.href, orderId:orderData.id});
  } catch (error) {
    console.error("Advertising PayPal checkout failed:", error);
    return json({error:"Could not start the EVERREACH advertising payment."},500);
  }
}

if (path === "/api/company/advertisements/capture" && request.method === "POST") {
  try {
    const user = await getUser(request, db);
    if (!user || user.role !== "company") {
      return json({error:"Company account access required."},403);
    }

    const company = await db.prepare(
      "SELECT id, verification_status FROM companies WHERE owner_email = ?"
    ).bind(user.email).first();

    if (!company || company.verification_status !== "approved") {
      return json({error:"An approved company account is required."},403);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json({error:"Invalid request body."},400);
    }

    const advertisementId = Number(body && body.advertisementId);
    const orderId = String(body && body.orderId || "").trim();

    if (!Number.isSafeInteger(advertisementId) || advertisementId <= 0 ||
        !orderId || orderId.length > 64) {
      return json({error:"Invalid advertising payment reference."},400);
    }

    const advertisement = await db.prepare(
      "SELECT id, status, package_id FROM advertisements WHERE id = ? AND company_id = ?"
    ).bind(advertisementId, company.id).first();

    if (!advertisement) {
      return json({error:"Advertisement not found."},404);
    }

    const payment = await db.prepare(
      "SELECT id, package_id, status, provider_order_id, provider_capture_id, amount_minor, idempotency_key FROM advertising_payments WHERE advertisement_id = ? AND company_id = ? AND provider_order_id = ?"
    ).bind(advertisementId, company.id, orderId).first();

    if (!payment || payment.provider_order_id !== orderId) {
      return json({error:"The advertising payment reference does not match this advertisement."},403);
    }

    const pkg = await db.prepare(
      "SELECT id, duration_days, price_minor, currency FROM advertising_packages WHERE id = ?"
    ).bind(payment.package_id).first();

    const expectedMinor = Number(payment.amount_minor);
    if (!pkg || Number(pkg.id) !== Number(payment.package_id) ||
        pkg.currency !== "USD" ||
        !Number.isSafeInteger(expectedMinor) || expectedMinor <= 0 ||
        Number(pkg.price_minor) !== expectedMinor ||
        Number(advertisement.package_id) !== Number(payment.package_id)) {
      return json({error:"The advertising payment does not match its saved package."},409);
    }

    const expectedAmount = (expectedMinor / 100).toFixed(2);
    const customId = "ad:" + advertisementId + ":package:" + payment.package_id;

    if (payment.status === "captured") {
      if (advertisement.status !== "pending_review") {
        const now = new Date().toISOString();
        await db.prepare(
          "UPDATE advertisements SET status = 'pending_review', package_id = ?, submitted_at = COALESCE(submitted_at, ?), updated_at = ? WHERE id = ? AND company_id = ? AND status IN ('pending_payment','pending_review')"
        ).bind(payment.package_id, now, now, advertisementId, company.id).run();
      }

      return json({
        ok:true,
        status:"pending_review",
        message:"Your advertising package payment has already been verified. Waiting for Admin Approval."
      });
    }

    if (payment.status !== "order_created" && payment.status !== "payer_approved") {
      return json({error:"This advertising payment is not eligible for capture."},409);
    }

    const paypal = await getPayPalAccess(env);
    const orderResponse = await fetch(
      paypal.base + "/v2/checkout/orders/" + encodeURIComponent(orderId),
      {
        headers:{
          "Authorization":"Bearer " + paypal.accessToken,
          "Content-Type":"application/json"
        }
      }
    );

    const order = await orderResponse.json();
    const unit = order.purchase_units && order.purchase_units[0];
    const orderAmount = unit && unit.amount;

    if (!orderResponse.ok || order.id !== orderId ||
        !unit || String(unit.custom_id || "") !== customId ||
        !orderAmount || orderAmount.currency_code !== "USD" ||
        orderAmount.value !== expectedAmount) {
      return json({error:"The PayPal order does not match this advertising package."},409);
    }

    let capture;

    if (order.status === "COMPLETED") {
      capture = unit.payments && unit.payments.captures && unit.payments.captures[0];
    } else if (order.status !== "APPROVED") {
        return json({error:"The PayPal order is not approved for capture."},409);
    } else {

      await db.prepare(
        "UPDATE advertising_payments SET status = 'payer_approved', updated_at = ? WHERE id = ? AND status = 'order_created'"
      ).bind(new Date().toISOString(), payment.id).run();

      const captureResponse = await fetch(
        paypal.base + "/v2/checkout/orders/" + encodeURIComponent(orderId) + "/capture",
        {
          method:"POST",
          headers:{
            "Authorization":"Bearer " + paypal.accessToken,
            "Content-Type":"application/json",
            "PayPal-Request-Id":payment.idempotency_key + "-capture",
            "Prefer":"return=representation"
          },
          body:"{}"
        }
      );

      const captureData = await captureResponse.json();
      const captureUnit = captureData.purchase_units && captureData.purchase_units[0];
      capture = captureUnit && captureUnit.payments && captureUnit.payments.captures && captureUnit.payments.captures[0];

      if (!captureResponse.ok || captureData.status !== "COMPLETED" ||
          !capture || capture.status !== "COMPLETED" ||
          !capture.id || !capture.amount ||
          capture.amount.currency_code !== "USD" ||
          capture.amount.value !== expectedAmount) {
        const recoveryResponse = await fetch(
          paypal.base + "/v2/checkout/orders/" + encodeURIComponent(orderId),
          {
            headers:{
              "Authorization":"Bearer " + paypal.accessToken,
              "Content-Type":"application/json"
            }
          }
        );

        const recoveryOrder = await recoveryResponse.json();
        const recoveryUnit = recoveryOrder.purchase_units && recoveryOrder.purchase_units[0];
        const recoveryCapture = recoveryUnit && recoveryUnit.payments && recoveryUnit.payments.captures && recoveryUnit.payments.captures[0];

        if (!recoveryResponse.ok || recoveryOrder.id !== orderId ||
            recoveryOrder.status !== "COMPLETED" ||
            !recoveryUnit || String(recoveryUnit.custom_id || "") !== customId ||
            !recoveryUnit.amount || recoveryUnit.amount.currency_code !== "USD" ||
            recoveryUnit.amount.value !== expectedAmount ||
            !recoveryCapture || recoveryCapture.status !== "COMPLETED" ||
            !recoveryCapture.id || !recoveryCapture.amount ||
            recoveryCapture.amount.currency_code !== "USD" ||
            recoveryCapture.amount.value !== expectedAmount) {
          console.error("Advertising PayPal capture not confirmed:", captureData.name || captureData.message || captureResponse.status);
          return json({error:"EVERREACH has not confirmed the completed advertising payment. The payment remains available for verification."},502);
        }

        capture = recoveryCapture;
      }
    }

    if (!capture || capture.status !== "COMPLETED" ||
        !capture.id || !capture.amount ||
        capture.amount.currency_code !== "USD" ||
        capture.amount.value !== expectedAmount) {
      return json({error:"The completed PayPal capture could not be verified."},502);
    }

    const capturedAt = capture.update_time || new Date().toISOString();
    const now = new Date().toISOString();

    const paymentUpdate = await db.prepare(
      "UPDATE advertising_payments SET status = 'captured', provider_capture_id = ?, captured_at = ?, updated_at = ? WHERE id = ? AND provider_order_id = ? AND status IN ('order_created','payer_approved')"
    ).bind(capture.id, capturedAt, now, payment.id, orderId).run();

    if (!paymentUpdate.meta || paymentUpdate.meta.changes !== 1) {
      const confirmedPayment = await db.prepare(
        "SELECT status, provider_capture_id FROM advertising_payments WHERE id = ?"
      ).bind(payment.id).first();

      if (!confirmedPayment || confirmedPayment.status !== "captured" ||
          confirmedPayment.provider_capture_id !== capture.id) {
        return json({error:"The payment was confirmed, but EVERREACH could not verify its saved payment record. Contact support."},409);
      }
    }

    const adUpdate = await db.prepare(
      "UPDATE advertisements SET status = 'pending_review', package_id = ?, submitted_at = COALESCE(submitted_at, ?), updated_at = ? WHERE id = ? AND company_id = ? AND status IN ('pending_payment','pending_review')"
    ).bind(payment.package_id, now, now, advertisementId, company.id).run();

    if (!adUpdate.meta || adUpdate.meta.changes !== 1) {
      const confirmedAd = await db.prepare(
        "SELECT status, package_id FROM advertisements WHERE id = ? AND company_id = ?"
      ).bind(advertisementId, company.id).first();

      if (!confirmedAd || confirmedAd.status !== "pending_review" ||
          Number(confirmedAd.package_id) !== Number(payment.package_id)) {
        return json({error:"Payment is recorded, but advertisement submission for Admin approval could not be confirmed. Contact support."},409);
      }
    }

    return json({
      ok:true,
      status:"pending_review",
      message:"Your advertising package payment has been verified. Your advertisement is waiting for Admin Approval."
    });
  } catch (error) {
    console.error("Advertising PayPal capture failed:", error);
    return json({error:"EVERREACH could not verify and complete the advertising payment. Contact support."},500);
  }
}

if (path === "/api/company/campaigns" && request.method === "GET") {
try {
const user = await getUser(request, db);

if (!user || user.role !== "company") {
return json({error:"Company account access required."},403);
}

const company = await db.prepare(
"SELECT id, verification_status FROM companies WHERE owner_email = ?"
).bind(user.email).first();

if (!company) {
return json({error:"Company profile not found."},404);
}

if (company.verification_status !== "approved") {
return json({error:"Your company account is not approved."},403);
}

const result = await db.prepare(
"SELECT id, title, description, instructions, target_url, currency, total_budget_minor, reward_per_completion_minor, max_completions, total_budget_usd_minor, reward_per_completion_usd_minor, platform_fee_usd_minor, fx_rate_to_usd, fx_provider, fx_rate_timestamp, fx_rate_date, theme_json, questions_json, status, rejection_reason, starts_at, ends_at, created_at, updated_at FROM campaigns WHERE company_id = ? ORDER BY updated_at DESC LIMIT 100"
).bind(company.id).all();

return json({
ok:true,
campaigns:result.results || []
});
} catch (error) {
console.error("Company campaign retrieval failed:",error);
return json({error:"Could not retrieve campaigns."},500);
}
}

if (path === "/api/company/campaign-performance" && request.method === "GET") {
  try {
    const user = await getUser(request, db);

    if (!user || user.role !== "company") {
      return json({error: "Company account access required."}, 403);
    }

    const company = await db.prepare(
      "SELECT id, verification_status FROM companies WHERE owner_email = ?"
    ).bind(user.email).first();

    if (!company) {
      return json({error: "Company profile not found."}, 404);
    }

    if (company.verification_status !== "approved") {
      return json({error: "Your company account is not approved."}, 403);
    }

    const performance = await db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM campaigns
         WHERE company_id = ? AND status IN ('approved', 'published'))
          AS approved_campaigns,
        (SELECT COUNT(*) FROM campaign_submissions s
         JOIN campaigns c ON c.id = s.campaign_id
         WHERE c.company_id = ? AND s.status = 'approved')
          AS approved_participants,
        (SELECT COUNT(*) FROM campaigns
        WHERE company_id = ? AND status = 'rejected')
        AS rejected_campaigns,
        (SELECT COUNT(*) FROM campaigns
        WHERE company_id = ? AND status = 'pending_review')
        AS pending_review
    `).bind(company.id, company.id, company.id, company.id).first();

    return json({
      ok: true,
      performance: {
        approvedCampaigns: Number(performance.approved_campaigns || 0),
        approvedParticipants: Number(performance.approved_participants || 0),
        rejectedCampaigns: Number(performance.rejected_campaigns || 0),
        pendingReview: Number(performance.pending_review || 0)
      }
    });
  } catch (error) {
    console.error("Company campaign performance retrieval failed.", error);
    return json({error: "Could not retrieve campaign performance."}, 500);
  }
}


if (path === "/api/company/campaign-performance-details" && request.method === "GET") {
  try {
    const user = await getUser(request, db);

    if (!user || user.role !== "company") {
      return json({error: "Company account access required."}, 403);
    }

    const company = await db.prepare(
      "SELECT id, verification_status FROM companies WHERE owner_email = ?"
    ).bind(user.email).first();

    if (!company) {
      return json({error: "Company profile not found."}, 404);
    }

    if (company.verification_status !== "approved") {
      return json({error: "Your company account is not approved."}, 403);
    }

    const approvedResult = await db.prepare(`
      SELECT
        c.id,
        c.title,
        c.status,
        COUNT(s.id) AS approved_participants
      FROM campaigns c
      LEFT JOIN campaign_submissions s
        ON s.campaign_id = c.id AND s.status = 'approved'
      WHERE c.company_id = ?
        AND c.status IN ('approved', 'published')
      GROUP BY c.id, c.title, c.status, c.created_at
      ORDER BY c.created_at DESC
    `).bind(company.id).all();

    const rejectedResult = await db.prepare(`
      SELECT
        id,
        title,
        status,
        rejection_reason,
        reviewed_at
      FROM campaigns
      WHERE company_id = ? AND status = 'rejected'
      ORDER BY updated_at DESC
    `).bind(company.id).all();

    return json({
      ok: true,
      approvedCampaigns: approvedResult.results || [],
      rejectedCampaigns: rejectedResult.results || []
    });
  } catch (error) {
    console.error("Company campaign performance details retrieval failed.", error);
    return json({error: "Could not retrieve campaign performance details."}, 500);
  }
}
if (path === "/api/company/campaigns" && request.method === "POST") {
try {
const user = await getUser(request, db);

if (!user || user.role !== "company") {
return json({error:"Company account access required."},403);
}

const company = await db.prepare(
"SELECT id, verification_status FROM companies WHERE owner_email = ?"
).bind(user.email).first();

if (!company) {
return json({error:"Company profile not found."},404);
}

if (company.verification_status !== "approved") {
return json({error:"Your company account is not approved."},403);
}

let body;
try {
body = await request.json();
} catch {
return json({error:"Invalid request body."},400);
}

if (!body || typeof body !== "object" || Array.isArray(body)) {
return json({error:"Invalid campaign details."},400);
}

const title = String(body.title || "").trim();
const description = String(body.description || "").trim();
const instructions = String(body.instructions || "").trim();
const targetUrl = String(body.targetUrl || "").trim();
const currency = String(body.currency || "").trim().toUpperCase();
const maxCompletions = Number(body.maxCompletions);

if (!/^[A-Z]{3}$/.test(currency) || !getCurrency(currency)) {
  return json({error:"Select a supported campaign currency."},400);
}

const rewardMinor = parseMoneyToMinorUnits(body.rewardPerCompletion, currency);

if (!title || title.length > 120) {
return json({error:"Campaign title is required and must not exceed 120 characters."},400);
}

if (!description || description.length > 5000) {
return json({error:"Campaign description is required and must not exceed 5000 characters."},400);
}

if (!instructions || instructions.length > 5000) {
return json({error:"Campaign instructions are required and must not exceed 5000 characters."},400);
}



if (rewardMinor === null) {
return json({error:"Enter a valid positive reward amount."},400);
}

if (!Number.isSafeInteger(maxCompletions) || maxCompletions < 1 || maxCompletions > 1000000) {
return json({error:"Maximum completions must be between 1 and 1,000,000."},400);
}

const totalBudgetMinor = parseMoneyToMinorUnits(body.totalBudget, currency);
if (totalBudgetMinor === null || totalBudgetMinor <= 0) {
return json({error: "Enter a valid required total campaign budget."}, 400);
}
const minimumRequiredBudget = rewardMinor * maxCompletions;
if (!Number.isSafeInteger(minimumRequiredBudget) || totalBudgetMinor < minimumRequiredBudget) {
return json({error: "The total campaign budget must cover rewards for all maximum completions."}, 400);
}

if (!Number.isSafeInteger(totalBudgetMinor) || totalBudgetMinor <= 0) {
return json({error:"The calculated campaign budget is too large."},400);
}

if (targetUrl.length > 2048) {
return json({error:"The target URL is too long."},400);
}

if (targetUrl) {
try {
const parsedUrl = new URL(targetUrl);
if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
return json({error:"The target URL must use HTTP or HTTPS."},400);
}
} catch {
return json({error:"Enter a valid target URL."},400);
}
}

const normalizeDate = value => {
if (value === undefined || value === null || value === "") return null;
const date = new Date(value);
if (Number.isNaN(date.getTime())) return undefined;
return date.toISOString();
};

const startsAt = normalizeDate(body.startsAt);
const endsAt = normalizeDate(body.endsAt);

if (startsAt === undefined || endsAt === undefined) {
return json({error:"Enter valid campaign start and end dates."},400);
}

if (startsAt && endsAt && new Date(endsAt) <= new Date(startsAt)) {
return json({error:"The campaign end date must be after its start date."},400);
}

let theme;
let questions;
try {
theme = validateCampaignTheme(body.theme || {}, env.CLOUDINARY_CLOUD_NAME);
questions = validateCampaignQuestions(body.questions || [], env.CLOUDINARY_CLOUD_NAME);
} catch (validationError) {
return json({error:validationError.message},400);
}

let fx;
try {
    fx = await getUsdExchangeRate(currency);
} catch (fxError) {
    console.error("Campaign exchange-rate lookup failed:", fxError);
    return json({
        error: "Unable to obtain a verified USD exchange rate for this currency. Please try again later or choose another currency."
    }, 503);
}

let totalBudgetUsdMinor;
let rewardUsdMinor;
let platformFeeUsdMinor;

try {
    totalBudgetUsdMinor = convertToUsdMinorUnits(
        totalBudgetMinor,
        currency,
        fx.rate
    );

    rewardUsdMinor = convertToUsdMinorUnits(
        rewardMinor,
        currency,
        fx.rate
    );

    const fee = (
        BigInt(totalBudgetUsdMinor) * 10n + 50n
    ) / 100n;

    if (fee > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error("Platform fee is outside the supported range.");
    }

    platformFeeUsdMinor = Number(fee);
} catch (conversionError) {
    console.error("Campaign USD conversion failed:", conversionError);
    return json({
        error: "The campaign amounts could not be converted safely into USD. Please review the amounts or choose another currency."
    }, 400);
}

const now = new Date().toISOString();

const result = await db.prepare(
    "INSERT INTO campaigns (company_id, created_by, title, description, instructions, target_url, currency, total_budget_minor, reward_per_completion_minor, max_completions, total_budget_usd_minor, reward_per_completion_usd_minor, platform_fee_usd_minor, fx_rate_to_usd, fx_provider, fx_rate_timestamp, fx_rate_date, theme_json, questions_json, status, starts_at, ends_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?)"
).bind(
    company.id,
    user.email,
    title,
    description,
    instructions,
    targetUrl || null,
    currency,
    totalBudgetMinor,
    rewardMinor,
    maxCompletions,
    totalBudgetUsdMinor,
    rewardUsdMinor,
    platformFeeUsdMinor,
    fx.rate,
    fx.provider,
    fx.retrievedAt,
    fx.rateDate,
 JSON.stringify(theme),
 JSON.stringify(questions),
    startsAt,
    endsAt,
    now,
    now
).run();

const campaignId = result.meta && result.meta.last_row_id;

if (!Number.isSafeInteger(campaignId)) {
    console.error("Campaign insert returned no valid ID.");
    return json({
        error: "Campaign may have been saved, but its confirmation could not be retrieved. Refresh your campaign list before retrying."
    }, 500);
}

const campaign = await db.prepare(
    "SELECT id, title, description, instructions, target_url, currency, total_budget_minor, reward_per_completion_minor, max_completions, total_budget_usd_minor, reward_per_completion_usd_minor, platform_fee_usd_minor, fx_rate_to_usd, fx_provider, fx_rate_timestamp, fx_rate_date, theme_json, questions_json, status, starts_at, ends_at, created_at, updated_at FROM campaigns WHERE id = ? AND company_id = ?"
).bind(campaignId, company.id).first();

return json({
ok:true,
message:"Campaign saved as a draft. No payment has been made and it has not been submitted for review.",
campaign
},201);

} catch (error) {
console.error("Company campaign creation failed:",error);
return json({error:"Could not save the campaign."},500);
}
}



if (path === "/api/company/campaigns/update" && request.method === "POST") {
  try {
    const user = await getUser(request, db);

    if (!user || user.role !== "company") {
      return json({ error: "Company account access required." }, 403);
    }

    const company = await db.prepare(
      "SELECT id, verification_status FROM companies WHERE owner_email = ?"
    ).bind(user.email).first();

    if (!company || company.verification_status !== "approved") {
      return json({ error: "An approved company account is required." }, 403);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: "Invalid request body." }, 400);
    }

    const campaignId = Number(body && body.campaignId);

    if (!Number.isSafeInteger(campaignId) || campaignId <= 0) {
      return json({ error: "Invalid campaign ID." }, 400);
    }

    const existing = await db.prepare(
      "SELECT id, theme_json, questions_json FROM campaigns WHERE id = ? AND company_id = ? AND status = 'draft'"
    ).bind(campaignId, company.id).first();

    if (!existing) {
      return json({ error: "Draft campaign not found." }, 404);
    }

    const payment = await db.prepare(
      "SELECT id, status FROM campaign_fee_payments WHERE campaign_id = ? AND company_id = ?"
    ).bind(campaignId, company.id).first();

    if (payment) {
      return json({
        error: "This draft cannot be edited because a PayPal payment record already exists."
      }, 409);
    }

    const title = String(body.title || "").trim();
    const description = String(body.description || "").trim();
    const instructions = String(body.instructions || "").trim();
    const targetUrl = String(body.targetUrl || "").trim();
    const currency = String(body.currency || "").trim().toUpperCase();
    const maxCompletions = Number(body.maxCompletions);

    if (!/^[A-Z]{3}$/.test(currency) || !getCurrency(currency)) {
      return json({ error: "Select a supported campaign currency." }, 400);
    }

    const rewardMinor = parseMoneyToMinorUnits(body.rewardPerCompletion, currency);

    if (!title || title.length > 120) {
      return json({ error: "Campaign title is required and must not exceed 120 characters." }, 400);
    }

    if (!description || description.length > 5000) {
      return json({ error: "Campaign description is required and must not exceed 5000 characters." }, 400);
    }

    if (!instructions || instructions.length > 5000) {
      return json({ error: "Campaign instructions are required and must not exceed 5000 characters." }, 400);
    }

    if (rewardMinor === null) {
      return json({ error: "Enter a valid positive reward amount." }, 400);
    }

    if (!Number.isSafeInteger(maxCompletions) || maxCompletions < 1 || maxCompletions > 1000000) {
      return json({ error: "Maximum completions must be between 1 and 1,000,000." }, 400);
    }

    const totalBudgetMinor = parseMoneyToMinorUnits(body.totalBudget, currency);

    if (totalBudgetMinor === null || totalBudgetMinor <= 0) {
      return json({ error: "Enter a valid required total campaign budget." }, 400);
    }

    const minimumRequiredBudget = rewardMinor * maxCompletions;

    if (!Number.isSafeInteger(minimumRequiredBudget) || totalBudgetMinor < minimumRequiredBudget) {
      return json({ error: "The total campaign budget must cover rewards for all maximum completions." }, 400);
    }

    if (!Number.isSafeInteger(totalBudgetMinor)) {
      return json({ error: "The campaign budget is too large." }, 400);
    }

    if (targetUrl.length > 2048) {
      return json({ error: "The target URL is too long." }, 400);
    }

    if (targetUrl) {
      try {
        const parsedUrl = new URL(targetUrl);
        if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
          return json({ error: "The target URL must use HTTP or HTTPS." }, 400);
        }
      } catch {
        return json({ error: "Enter a valid target URL." }, 400);
      }
    }

    const normalizeDate = value => {
      if (value === undefined || value === null || value === "") return null;
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return undefined;
      return date.toISOString();
    };

    const startsAt = normalizeDate(body.startsAt);
    const endsAt = normalizeDate(body.endsAt);

    if (startsAt === undefined || endsAt === undefined) {
      return json({ error: "Enter valid campaign start and end dates." }, 400);
    }

    if (startsAt && endsAt && new Date(endsAt) <= new Date(startsAt)) {
      return json({ error: "The campaign end date must be after its start date." }, 400);
    }

    let fx;
    try {
      fx = await getUsdExchangeRate(currency);
    } catch (fxError) {
      console.error("Campaign update exchange-rate lookup failed:", fxError);
      return json({
        error: "Unable to obtain a verified USD exchange rate. Please try again later."
      }, 503);
    }

    let totalBudgetUsdMinor;
    let rewardUsdMinor;
    let platformFeeUsdMinor;

    try {
      totalBudgetUsdMinor = convertToUsdMinorUnits(totalBudgetMinor, currency, fx.rate);
      rewardUsdMinor = convertToUsdMinorUnits(rewardMinor, currency, fx.rate);

      const fee = (BigInt(totalBudgetUsdMinor) * 10n + 50n) / 100n;

      if (fee > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error("Platform fee is outside the supported range.");
      }

      platformFeeUsdMinor = Number(fee);
    } catch (conversionError) {
      console.error("Campaign update USD conversion failed:", conversionError);
      return json({
        error: "Campaign amounts could not be converted safely into USD."
      }, 400);
    }

    let themeJson = existing.theme_json || "{}";
  let questionsJson = existing.questions_json || "[]";

  try {
    if (Object.prototype.hasOwnProperty.call(body, "theme")) {
      themeJson = JSON.stringify(
        validateCampaignTheme(body.theme, env.CLOUDINARY_CLOUD_NAME)
      );
    }

    if (Object.prototype.hasOwnProperty.call(body, "questions")) {
      questionsJson = JSON.stringify(
        validateCampaignQuestions(body.questions, env.CLOUDINARY_CLOUD_NAME)
      );
    }
  } catch (validationError) {
    return json({ error: validationError.message }, 400);
  }

  const now = new Date().toISOString();

    const updated = await db.prepare(
      "UPDATE campaigns SET title = ?, description = ?, instructions = ?, target_url = ?, currency = ?, total_budget_minor = ?, reward_per_completion_minor = ?, max_completions = ?, total_budget_usd_minor = ?, reward_per_completion_usd_minor = ?, platform_fee_usd_minor = ?, fx_rate_to_usd = ?, fx_provider = ?, fx_rate_timestamp = ?, fx_rate_date = ?, theme_json = ?, questions_json = ?, starts_at = ?, ends_at = ?, updated_at = ? WHERE id = ? AND company_id = ? AND status = 'draft'"
    ).bind(
      title,
      description,
      instructions,
      targetUrl || null,
      currency,
      totalBudgetMinor,
      rewardMinor,
      maxCompletions,
      totalBudgetUsdMinor,
      rewardUsdMinor,
      platformFeeUsdMinor,
      fx.rate,
      fx.provider,
      fx.retrievedAt,
      fx.rateDate,
    themeJson,
    questionsJson,
      startsAt,
      endsAt,
      now,
      campaignId,
      company.id
    ).run();

    if (!updated.meta || updated.meta.changes !== 1) {
      return json({ error: "The draft could not be updated. Refresh and try again." }, 409);
    }

    const campaign = await db.prepare(
      "SELECT id, title, description, instructions, target_url, currency, total_budget_minor, reward_per_completion_minor, max_completions, total_budget_usd_minor, reward_per_completion_usd_minor, platform_fee_usd_minor, fx_rate_to_usd, fx_provider, fx_rate_timestamp, fx_rate_date, theme_json, questions_json, status, rejection_reason, starts_at, ends_at, created_at, updated_at FROM campaigns WHERE id = ? AND company_id = ?"
    ).bind(campaignId, company.id).first();

    return json({
      ok: true,
      message: "Campaign draft updated successfully. No payment has been made.",
      campaign
    });
  } catch (error) {
    console.error("Company campaign update failed:", error);
    return json({ error: "Could not update the campaign draft." }, 500);
  }
}


if (path === "/api/company/campaigns/delete" && request.method === "POST") {
  try {
    const user = await getUser(request, db);

    if (!user || user.role !== "company") {
      return json({ error: "Company account access required." }, 403);
    }

    const company = await db.prepare(
      "SELECT id, verification_status FROM companies WHERE owner_email = ?"
    ).bind(user.email).first();

    if (!company || company.verification_status !== "approved") {
      return json({ error: "An approved company account is required." }, 403);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: "Invalid request body." }, 400);
    }

    const campaignId = Number(body && body.campaignId);

    if (!Number.isSafeInteger(campaignId) || campaignId <= 0) {
      return json({ error: "Invalid campaign ID." }, 400);
    }

    const campaign = await db.prepare(
      "SELECT id FROM campaigns WHERE id = ? AND company_id = ? AND status = 'draft'"
    ).bind(campaignId, company.id).first();

    if (!campaign) {
      return json({ error: "Draft campaign not found." }, 404);
    }

    const payment = await db.prepare(
      "SELECT id FROM campaign_fee_payments WHERE campaign_id = ? AND company_id = ?"
    ).bind(campaignId, company.id).first();

    if (payment) {
      return json({
        error: "This draft cannot be deleted because a service-fee payment record already exists."
      }, 409);
    }

    const result = await db.prepare(
      "DELETE FROM campaigns WHERE id = ? AND company_id = ? AND status = 'draft'"
    ).bind(campaignId, company.id).run();

    if (!result.meta || result.meta.changes !== 1) {
      return json({ error: "The draft could not be deleted. Refresh and try again." }, 409);
    }

    return json({ ok: true, message: "Campaign draft deleted successfully." });
  } catch (error) {
    console.error("Company campaign deletion failed:", error);
    return json({ error: "Could not delete the campaign draft." }, 500);
  }
}

if (path === "/api/company/campaigns/checkout" && request.method === "POST") {
  try {
    const user = await getUser(request, db);

    if (!user || user.role !== "company") {
      return json({error:"Company account access required."},403);
    }

    const company = await db.prepare(
      "SELECT id, verification_status FROM companies WHERE owner_email = ?"
    ).bind(user.email).first();

    if (!company || company.verification_status !== "approved") {
      return json({error:"An approved company account is required."},403);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json({error:"Invalid request body."},400);
    }

    const campaignId = Number(body && body.campaignId);

    if (!Number.isSafeInteger(campaignId) || campaignId <= 0) {
      return json({error:"Invalid campaign ID."},400);
    }

    const campaign = await db.prepare(
      "SELECT id, title, platform_fee_usd_minor, status FROM campaigns WHERE id = ? AND company_id = ?"
    ).bind(campaignId, company.id).first();

    if (!campaign) {
      return json({error:"Campaign not found."},404);
    }

    if (campaign.status !== "draft") {
      return json({error:"Only saved draft campaigns can enter checkout."},409);
    }

    const feeMinor = Number(campaign.platform_fee_usd_minor);

    if (!Number.isSafeInteger(feeMinor) || feeMinor <= 0) {
      return json({error:"The saved campaign service fee is invalid."},400);
    }

    const amount = (feeMinor / 100).toFixed(2);

    let payment = await db.prepare(
      "SELECT id, status, paypal_order_id, idempotency_key, amount_usd_minor FROM campaign_fee_payments WHERE campaign_id = ? AND company_id = ?"
    ).bind(campaignId, company.id).first();

    if (payment && Number(payment.amount_usd_minor) !== feeMinor) {
      return json({error:"The saved payment amount does not match the campaign fee. Contact support."},409);
    }

    if (payment && payment.status === "captured") {
      return json({error:"This campaign's service fee has already been paid."},409);
    }

    if (payment && payment.status !== "order_created" && payment.status !== "failed") {
      return json({error:"This campaign payment cannot be restarted. Contact support."},409);
    }

    const paypal = await getPayPalAccess(env);

    if (payment && payment.status === "order_created" && payment.paypal_order_id) {
      const existingResponse = await fetch(
        paypal.base + "/v2/checkout/orders/" + encodeURIComponent(payment.paypal_order_id),
        {
          headers: {
            "Authorization": "Bearer " + paypal.accessToken,
            "Content-Type": "application/json"
          }
        }
      );

      const existingOrder = await existingResponse.json();

      if (existingResponse.ok && existingOrder.id === payment.paypal_order_id) {
        const existingAmount = existingOrder.purchase_units &&
          existingOrder.purchase_units[0] &&
          existingOrder.purchase_units[0].amount;

        if (
          !existingAmount ||
          existingAmount.currency_code !== "USD" ||
          existingAmount.value !== amount
        ) {
          return json({error:"The existing service-fee payment amount could not be verified. Please contact EVERREACH support."},502);
        }

        const approval = (existingOrder.links || []).find(
          link => link.rel === "approve" || link.rel === "payer-action"
        );

        if (approval && approval.href) {
          return json({
            ok:true,
            approvalUrl:approval.href,
            orderId:existingOrder.id
          });
        }

        if (existingOrder.status === "APPROVED") {
          return json({
            ok:true,
            approved:true,
            orderId:existingOrder.id
          });
        }
      }

      if (payment && payment.status === "order_created" && payment.paypal_order_id) {
    return json({error:"The existing service-fee payment could not be safely resumed. Please contact EVERREACH support."},502);
  }
    }

    const now = new Date().toISOString();
    const idempotencyKey = payment && payment.status === "order_created"
      ? payment.idempotency_key
      : "everreach-campaign-" + campaignId + "-" + crypto.randomUUID();

    if (!idempotencyKey) {
      return json({error:"Could not create a secure payment reference."},500);
    }

    if (!payment) {
      await db.prepare(
        "INSERT INTO campaign_fee_payments (campaign_id, company_id, provider, currency, amount_usd_minor, status, idempotency_key, created_at, updated_at) VALUES (?, ?, 'paypal', 'USD', ?, 'order_created', ?, ?, ?)"
      ).bind(
        campaignId,
        company.id,
        feeMinor,
        idempotencyKey,
        now,
        now
      ).run();
    } else if (payment.status === "failed") {
      await db.prepare(
        "UPDATE campaign_fee_payments SET status = 'order_created', paypal_order_id = NULL, paypal_capture_id = NULL, idempotency_key = ?, updated_at = ? WHERE campaign_id = ? AND company_id = ? AND status = 'failed'"
      ).bind(
        idempotencyKey,
        now,
        campaignId,
        company.id
      ).run();
    }

    const origin = new URL(request.url).origin;
    const returnUrl = origin + "/company-campaigns.html?paypal=return&campaign_id=" + campaignId;
    const cancelUrl = origin + "/company-campaigns.html?paypal=cancel&campaign_id=" + campaignId;

    const orderResponse = await fetch(
      paypal.base + "/v2/checkout/orders",
      {
        method: "POST",
        headers: {
          "Authorization": "Bearer " + paypal.accessToken,
          "Content-Type": "application/json",
          "PayPal-Request-Id": idempotencyKey,
          "Prefer": "return=representation"
        },
        body: JSON.stringify({
          intent: "CAPTURE",
          purchase_units: [{
            reference_id: String(campaignId),
            custom_id: String(campaignId),
            description: "EVERREACH campaign service fee",
            amount: {
              currency_code: "USD",
              value: amount
            }
          }],
          payment_source: {
            paypal: {
              experience_context: {
                return_url: returnUrl,
                cancel_url: cancelUrl,
                brand_name: "EVERREACH TECHNOLOGIES",
                landing_page: "GUEST_CHECKOUT",
                user_action: "PAY_NOW"
              }
            }
          }
        })
      }
    );

    const orderData = await orderResponse.json();

    if (!orderResponse.ok || !orderData.id) {
      await db.prepare(
        "UPDATE campaign_fee_payments SET status = 'failed', updated_at = ? WHERE campaign_id = ? AND company_id = ? AND status = 'order_created'"
      ).bind(new Date().toISOString(), campaignId, company.id).run();

      console.error("PayPal order creation failed:", orderData.name || orderData.message || orderResponse.status);
      return json({error:"EVERREACH could not start the service-fee payment. No payment was confirmed."},502);
    }

    const approval = (orderData.links || []).find(
      link => link.rel === "approve" || link.rel === "payer-action"
    );

    await db.prepare(
      "UPDATE campaign_fee_payments SET paypal_order_id = ?, updated_at = ? WHERE campaign_id = ? AND company_id = ? AND status = 'order_created'"
    ).bind(
      orderData.id,
      new Date().toISOString(),
      campaignId,
      company.id
    ).run();

    if (!approval || !approval.href) {
      return json({error:"The service-fee payment was prepared but could not be opened. Please contact EVERREACH support."},502);
    }

    return json({
      ok:true,
      approvalUrl:approval.href,
      orderId:orderData.id
    });
  } catch (error) {
    console.error("Campaign PayPal checkout failed:", error);
    return json({error:"Could not start the EVERREACH service-fee payment. No payment is confirmed."},500);
  }
}


if (path === "/api/company/campaigns/capture" && request.method === "POST") {
  try {
    const user = await getUser(request, db);

    if (!user || user.role !== "company") {
      return json({error:"Company account access required."},403);
    }

    const company = await db.prepare(
      "SELECT id, verification_status FROM companies WHERE owner_email = ?"
    ).bind(user.email).first();

    if (!company || company.verification_status !== "approved") {
      return json({error:"An approved company account is required."},403);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json({error:"Invalid request body."},400);
    }

    const campaignId = Number(body && body.campaignId);
    const orderId = String(body && body.orderId || "").trim();

    if (!Number.isSafeInteger(campaignId) || campaignId <= 0 || !orderId || orderId.length > 64) {
      return json({error:"Invalid campaign or service-fee payment reference."},400);
    }

    const campaign = await db.prepare(
      "SELECT id, status, platform_fee_usd_minor FROM campaigns WHERE id = ? AND company_id = ?"
    ).bind(campaignId, company.id).first();

    if (!campaign) {
      return json({error:"Campaign not found."},404);
    }

    if (campaign.status !== "draft" && campaign.status !== "pending_review") {
      return json({error:"This campaign cannot be submitted for review."},409);
    }

    const payment = await db.prepare(
      "SELECT id, status, paypal_order_id, amount_usd_minor, idempotency_key FROM campaign_fee_payments WHERE campaign_id = ? AND company_id = ?"
    ).bind(campaignId, company.id).first();

    if (!payment || payment.paypal_order_id !== orderId) {
      return json({error:"The service-fee payment reference does not match this campaign."},403);
    }

    if (Number(payment.amount_usd_minor) !== Number(campaign.platform_fee_usd_minor)) {
      return json({error:"The payment amount does not match the saved campaign fee."},409);
    }

    if (payment.status === "captured") {
      await db.prepare(
        "UPDATE campaigns SET status = 'pending_review', updated_at = ? WHERE id = ? AND company_id = ? AND status = 'draft'"
      ).bind(new Date().toISOString(), campaignId, company.id).run();

      return json({
        ok:true,
        status:"pending_review",
        message:"Your 10% service-fee payment has already been verified. Waiting for Admin Approval."
      });
    }

    if (payment.status !== "order_created" && payment.status !== "payer_approved") {
      return json({error:"This payment is not eligible for capture."},409);
    }

    const paypal = await getPayPalAccess(env);

    const orderResponse = await fetch(
      paypal.base + "/v2/checkout/orders/" + encodeURIComponent(orderId),
      {
        headers: {
          "Authorization": "Bearer " + paypal.accessToken,
          "Content-Type": "application/json"
        }
      }
    );

    const order = await orderResponse.json();

    if (!orderResponse.ok || order.id !== orderId) {
      return json({error:"EVERREACH could not verify the service-fee payment reference."},502);
    }

    const purchaseUnit = order.purchase_units && order.purchase_units[0];
    const orderAmount = purchaseUnit && purchaseUnit.amount;
    const expectedAmount = (Number(payment.amount_usd_minor) / 100).toFixed(2);

    if (
      !purchaseUnit ||
      String(purchaseUnit.custom_id || "") !== String(campaignId) ||
      !orderAmount ||
      orderAmount.currency_code !== "USD" ||
      orderAmount.value !== expectedAmount
    ) {
      return json({error:"The payment details do not match this campaign's saved service fee."},409);
    }

    if (order.status === "COMPLETED") {
      const existingCapture =
        purchaseUnit.payments &&
        purchaseUnit.payments.captures &&
        purchaseUnit.payments.captures[0];

      if (
        !existingCapture ||
        existingCapture.status !== "COMPLETED" ||
        !existingCapture.id ||
        !existingCapture.amount ||
        existingCapture.amount.currency_code !== "USD" ||
        existingCapture.amount.value !== expectedAmount
      ) {
        return json({error:"The payment appears completed, but EVERREACH could not verify the actual payment. Please contact support."},502);
      }

      const recoveredAt = existingCapture.update_time || new Date().toISOString();

      const paymentUpdate = await db.prepare(
        "UPDATE campaign_fee_payments SET status = 'captured', paypal_capture_id = ?, captured_at = ?, updated_at = ? WHERE campaign_id = ? AND company_id = ? AND paypal_order_id = ? AND status IN ('order_created','payer_approved')"
      ).bind(
        existingCapture.id,
        recoveredAt,
        new Date().toISOString(),
        campaignId,
        company.id,
        orderId
      ).run();

      if (!paymentUpdate.meta || paymentUpdate.meta.changes !== 1) {
        const confirmedPayment = await db.prepare(
          "SELECT status, paypal_capture_id FROM campaign_fee_payments WHERE campaign_id = ? AND company_id = ? AND paypal_order_id = ?"
        ).bind(campaignId, company.id, orderId).first();

        if (!confirmedPayment || confirmedPayment.status !== "captured" || confirmedPayment.paypal_capture_id !== existingCapture.id) {
          return json({error:"The payment was verified, but EVERREACH could not confirm its payment record. Please contact support."},409);
        }
      }

      const campaignUpdate = await db.prepare(
        "UPDATE campaigns SET status = 'pending_review', updated_at = ? WHERE id = ? AND company_id = ? AND status = 'draft'"
      ).bind(
        new Date().toISOString(),
        campaignId,
        company.id
      ).run();

      if (!campaignUpdate.meta || campaignUpdate.meta.changes !== 1) {
        const confirmedCampaign = await db.prepare(
          "SELECT status FROM campaigns WHERE id = ? AND company_id = ?"
        ).bind(campaignId, company.id).first();

        if (!confirmedCampaign || confirmedCampaign.status !== "pending_review") {
          return json({error:"Payment is recorded, but campaign submission for admin approval could not be confirmed. Please contact EVERREACH support."},409);
        }
      }

      return json({
        ok:true,
        status:"pending_review",
        message:"Your 10% service-fee payment has been verified. Waiting for Admin Approval."
      });
    }

    if (order.status !== "APPROVED") {
      return json({error:"Payment approval has not been confirmed. No payment was captured."},409);
    }

    await db.prepare(
      "UPDATE campaign_fee_payments SET status = 'payer_approved', updated_at = ? WHERE campaign_id = ? AND company_id = ? AND paypal_order_id = ? AND status = 'order_created'"
    ).bind(
      new Date().toISOString(),
      campaignId,
      company.id,
      orderId
    ).run();

    const captureResponse = await fetch(
      paypal.base + "/v2/checkout/orders/" + encodeURIComponent(orderId) + "/capture",
      {
        method: "POST",
        headers: {
          "Authorization": "Bearer " + paypal.accessToken,
          "Content-Type": "application/json",
          "PayPal-Request-Id": payment.idempotency_key + "-capture",
          "Prefer": "return=representation"
        },
        body: "{}"
      }
    );

    const captureData = await captureResponse.json();
    let capture = captureData.purchase_units &&
    captureData.purchase_units[0] &&
    captureData.purchase_units[0].payments &&
    captureData.purchase_units[0].payments.captures &&
    captureData.purchase_units[0].payments.captures[0];

  if (
    !captureResponse.ok ||
    captureData.status !== "COMPLETED" ||
    !capture ||
    capture.status !== "COMPLETED" ||
    !capture.id ||
    !capture.amount ||
    capture.amount.currency_code !== "USD" ||
    capture.amount.value !== expectedAmount
  ) {
    const recoveryResponse = await fetch(
      paypal.base + "/v2/checkout/orders/" + encodeURIComponent(orderId),
      {
        headers: {
          "Authorization": "Bearer " + paypal.accessToken,
          "Content-Type": "application/json"
        }
      }
    );

    const recoveryOrder = await recoveryResponse.json();
    const recoveryUnit = recoveryOrder.purchase_units &&
      recoveryOrder.purchase_units[0];
    const recoveryCapture = recoveryUnit &&
      recoveryUnit.payments &&
      recoveryUnit.payments.captures &&
      recoveryUnit.payments.captures[0];

    if (
      !recoveryResponse.ok ||
      recoveryOrder.id !== orderId ||
      recoveryOrder.status !== "COMPLETED" ||
      !recoveryUnit ||
      String(recoveryUnit.custom_id || "") !== String(campaignId) ||
      !recoveryUnit.amount ||
      recoveryUnit.amount.currency_code !== "USD" ||
      recoveryUnit.amount.value !== expectedAmount ||
      !recoveryCapture ||
      recoveryCapture.status !== "COMPLETED" ||
      !recoveryCapture.id ||
      !recoveryCapture.amount ||
      recoveryCapture.amount.currency_code !== "USD" ||
      recoveryCapture.amount.value !== expectedAmount
    ) {
      console.error(
        "PayPal capture not confirmed:",
        captureData.name || captureData.message || captureResponse.status
      );
      return json({
        error:"EVERREACH has not confirmed the completed payment. The payment remains available for verification."
      },502);
    }

    capture = recoveryCapture;
  }

  const capturedAt = capture.update_time || new Date().toISOString();

  const paymentUpdate = await db.prepare(
    "UPDATE campaign_fee_payments SET status = 'captured', paypal_capture_id = ?, captured_at = ?, updated_at = ? WHERE campaign_id = ? AND company_id = ? AND paypal_order_id = ? AND status = 'payer_approved'"
  ).bind(
    capture.id,
    capturedAt,
    new Date().toISOString(),
    campaignId,
    company.id,
    orderId
  ).run();

  if (!paymentUpdate.meta || paymentUpdate.meta.changes !== 1) {
    const confirmedPayment = await db.prepare(
      "SELECT status, paypal_capture_id FROM campaign_fee_payments WHERE campaign_id = ? AND company_id = ? AND paypal_order_id = ?"
    ).bind(campaignId, company.id, orderId).first();

    if (!confirmedPayment || confirmedPayment.status !== "captured" || confirmedPayment.paypal_capture_id !== capture.id) {
      return json({error:"The payment was confirmed, but EVERREACH could not verify its saved payment record. Please contact support."},409);
    }
  }

  const campaignUpdate = await db.prepare(
    "UPDATE campaigns SET status = 'pending_review', updated_at = ? WHERE id = ? AND company_id = ? AND status = 'draft'"
  ).bind(
    new Date().toISOString(),
    campaignId,
    company.id
  ).run();

  if (!campaignUpdate.meta || campaignUpdate.meta.changes !== 1) {
    const confirmedCampaign = await db.prepare(
      "SELECT status FROM campaigns WHERE id = ? AND company_id = ?"
    ).bind(campaignId, company.id).first();

    if (!confirmedCampaign || confirmedCampaign.status !== "pending_review") {
      return json({error:"Payment is recorded, but submission for admin approval could not be confirmed. Please contact EVERREACH support."},409);
    }
  }

    return json({
      ok:true,
      status:"pending_review",
      message:"Your 10% service-fee payment has been verified. Waiting for Admin Approval."
    });
  } catch (error) {
    console.error("Campaign PayPal capture failed:", error);
    return json({error:"EVERREACH could not verify and complete the service-fee payment. Please contact support."},500);
  }
}

return json({error:"API route not found."},404);
}

export default {
    async fetch(request, env) {
        try {
            const url = new URL(request.url);
            if (url.pathname.startsWith("/api/"))
                return await api(request,env);
            if (url.pathname === "/admin.html") {
        const user = await getUser(request, env.DB);

        if (!user || user.role !== "admin") {
          return Response.redirect(
            new URL("/login.html", request.url), 302
          );
        }
      }

        if (url.pathname === "/company-dashboard.html" || url.pathname === "/company-campaigns.html") {
          const user = await getUser(request, env.DB);

          if (!user || user.role !== "company") {
            return Response.redirect(
              new URL("/login.html", request.url), 302
            );
          }
        const company = await env.DB.prepare(
          "SELECT verification_status FROM companies WHERE owner_email = ?"
        ).bind(user.email).first();

        if (!company || company.verification_status !== "approved") {
          return Response.redirect(
            new URL("/login.html", request.url), 302
          );
        }

        }

      return await env.ASSETS.fetch(request);
        } catch (error) {
            console.error(error);
            return json({error:"Internal server error."},500);
        }
    },

  async scheduled(controller, env, ctx) {
    const cutoff = new Date(
      Date.now() - 24 * 60 * 60 * 1000
    ).toISOString();

    try {
      const result = await env.DB.prepare(
        "DELETE FROM activity_logs WHERE created_at < ?"
      ).bind(cutoff).run();

      console.log(
        "Activity cleanup completed. Deleted records:",
        result.meta?.changes || 0
      );
    } catch (error) {
      console.error("Activity cleanup failed:", error);
      throw error;
    }
  }
};
