import { CURRENCIES } from "./currency-registry.js";

const form = document.getElementById("campaignForm");
const currencySelect = document.getElementById("campaignCurrency");
const campaignList = document.getElementById("campaignList");
const campaignMessage = document.getElementById("campaignMessage");
const refreshButton = document.getElementById("refreshCampaigns");

function showMessage(message, isError = false) {
    campaignMessage.textContent = message;
    campaignMessage.style.display = "block";
    campaignMessage.style.color = isError ? "#ff8d96" : "#8ed9a8";
}

function clearMessage() {
    campaignMessage.textContent = "";
    campaignMessage.style.display = "none";
}

function addCurrencies() {
  currencySelect.replaceChildren();

  for (const currency of CURRENCIES) {
    const option = document.createElement("option");
    option.value = currency.code;
    option.textContent = `${currency.code} - ${currency.name}`;
    currencySelect.appendChild(option);
  }

  currencySelect.value = "USD";
}

function updateBudgetEstimate() {
const reward = Number(document.getElementById("campaignReward").value);
const completions = Number(document.getElementById("campaignMaxCompletions").value);
const currency = currencySelect.value;
const currencyInfo = CURRENCIES.find(item => item.code === currency);
const digits = currencyInfo ? currencyInfo.minorUnits : 2;

const valid = Number.isFinite(reward) && reward > 0 &&
Number.isSafeInteger(completions) && completions > 0;
const total = valid ? reward * completions : 0;
const fee = total * 0.25;

function formatAmount(amount) {
try {
return new Intl.NumberFormat(undefined, {
style: "currency",
currency,
minimumFractionDigits: digits,
maximumFractionDigits: digits
}).format(amount);
} catch {
return `${currency} ${amount.toFixed(digits)}`;
}
}

document.getElementById("campaignEstimatedTotal").textContent = formatAmount(total);
const feeDisplay = document.getElementById("campaignEstimatedFee");
if (feeDisplay) feeDisplay.textContent = formatAmount(fee);

for (const id of ["campaignUsdBudget", "campaignUsdReward", "campaignPlatformFee"]) {
const element = document.getElementById(id);
if (element) element.textContent = "Save draft to obtain a fresh verified USD conversion";
}
}

async function campaignRequest(url, options = {}) {
    const response = await fetch(url, {
        credentials: "same-origin",
        cache: "no-store",
        ...options,
        headers: {
            "Content-Type": "application/json",
            ...(options.headers || {})
        }
    });

    const data = await response.json();

    if (response.status === 401 || response.status === 403) {
        window.location.replace("/login.html");
        throw new Error("Please sign in with an approved company account.");
    }

    if (!response.ok || !data.ok) {
        throw new Error(data.error || "Campaign request failed.");
    }

    return data;
}

function formatMoney(minorUnits, currency) {
    const item = CURRENCIES.find(entry => entry.code === currency);
    const digits = item ? item.minorUnits : 2;
    const amount = Number(minorUnits) / (10 ** digits);

    try {
        return new Intl.NumberFormat(undefined, {
            style: "currency",
            currency,
            minimumFractionDigits: digits,
            maximumFractionDigits: digits
        }).format(amount);
    } catch {
        return `${currency} ${amount.toFixed(digits)}`;
    }
}


function displayVerifiedUsd(campaign) {
if (!campaign) return;

const values = [
["campaignUsdBudget", campaign.total_budget_usd_minor],
["campaignUsdReward", campaign.reward_per_completion_usd_minor],
["campaignPlatformFee", campaign.platform_fee_usd_minor]
];

for (const [id, value] of values) {
const element = document.getElementById(id);
if (element) {
element.textContent = Number.isSafeInteger(value)
? formatMoney(value, "USD")
: "Not available";
}
}
}

function renderCampaigns(campaigns) {
    campaignList.replaceChildren();

    if (!campaigns.length) {
        const empty = document.createElement("p");
        empty.textContent = "You have not created any campaigns yet.";
        campaignList.appendChild(empty);
        return;
    }

    for (const campaign of campaigns) {
        const card = document.createElement("article");
        card.className = "campaign-item";

        const heading = document.createElement("h4");
        heading.textContent = campaign.title;

        const description = document.createElement("p");
        description.textContent = campaign.description;

        const budget = document.createElement("p");
        budget.textContent =
            `Total reward budget: ${formatMoney(campaign.total_budget_minor, campaign.currency)}`;

        const reward = document.createElement("p");
        reward.textContent =
            `Reward per completion: ${formatMoney(campaign.reward_per_completion_minor, campaign.currency)}`;

        const participants = document.createElement("p");
        participants.textContent =
            `Maximum completions: ${campaign.max_completions}`;

        const status = document.createElement("p");
        status.textContent = `Status: ${campaign.status}`;

        card.append(heading, description, budget, reward, participants, status);
        campaignList.appendChild(card);
    }
}

async function loadCampaigns() {
    campaignList.textContent = "Loading campaigns...";

    try {
        const result = await campaignRequest("/api/company/campaigns");
        const campaigns = result.campaigns || [];
renderCampaigns(campaigns);

if (campaigns.length) {
displayVerifiedUsd(campaigns[0]);
}
    } catch (error) {
        campaignList.textContent = "";
        showMessage(error.message || "Could not load campaigns.", true);
    }
}

form.addEventListener("submit", async event => {
    event.preventDefault();
    clearMessage();

    const submitButton = form.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    submitButton.textContent = "Saving...";

    const payload = {
        title: document.getElementById("campaignTitle").value.trim(),
        description: document.getElementById("campaignDescription").value.trim(),
        instructions: document.getElementById("campaignInstructions").value.trim(),
        targetUrl: document.getElementById("campaignTargetUrl").value.trim(),
        currency: currencySelect.value,
        rewardPerCompletion: document.getElementById("campaignReward").value,
        maxCompletions: document.getElementById("campaignMaxCompletions").value,
        startsAt: document.getElementById("campaignStartsAt").value,
        endsAt: document.getElementById("campaignEndsAt").value
    };

    try {
        const result = await campaignRequest("/api/company/campaigns", {
            method: "POST",
            body: JSON.stringify(payload)
        });

        form.reset();
    currencySelect.value = "USD";
    updateBudgetEstimate();
        currencySelect.value = "USD";

        displayVerifiedUsd(result.campaign);
showMessage(result.message || "Campaign draft saved successfully.");
        await loadCampaigns();
    } catch (error) {
        showMessage(error.message || "Could not save campaign draft.", true);
    } finally {
        submitButton.disabled = false;
        submitButton.textContent = "Save Campaign Draft";
    }
});


const launchButton = document.getElementById("launchCampaignButton");

launchButton.addEventListener("click", async () => {
  clearMessage();

  if (!form.reportValidity()) return;

  launchButton.disabled = true;
  launchButton.textContent = "Preparing checkout...";

  const payload = {
    title: document.getElementById("campaignTitle").value.trim(),
    description: document.getElementById("campaignDescription").value.trim(),
    instructions: document.getElementById("campaignInstructions").value.trim(),
    targetUrl: document.getElementById("campaignTargetUrl").value.trim(),
    currency: currencySelect.value,
    rewardPerCompletion: document.getElementById("campaignReward").value,
    maxCompletions: document.getElementById("campaignMaxCompletions").value,
    startsAt: document.getElementById("campaignStartsAt").value,
    endsAt: document.getElementById("campaignEndsAt").value
  };

  try {
    const saved = await campaignRequest("/api/company/campaigns", {
      method: "POST",
      body: JSON.stringify(payload)
    });

    const campaignId = saved.campaign && saved.campaign.id;

    if (!Number.isSafeInteger(campaignId) || campaignId <= 0) {
      throw new Error("Campaign was saved, but its ID could not be confirmed. Check your saved campaigns.");
    }

    displayVerifiedUsd(saved.campaign);
    showMessage(
      "Verified service fee: " +
      formatMoney(saved.campaign.platform_fee_usd_minor, "USD") +
      ". Preparing PayPal payment..."
    );

    const checkout = await campaignRequest("/api/company/campaigns/checkout", {
      method: "POST",
      body: JSON.stringify({campaignId})
    });

    if (!checkout.approvalUrl || !checkout.approvalUrl.startsWith("https://")) {
      throw new Error("PayPal did not provide a valid approval link. Your campaign remains a draft.");
    }

    window.location.assign(checkout.approvalUrl);
  } catch (error) {
    showMessage(error.message || "Could not start campaign checkout.", true);
    launchButton.disabled = false;
    launchButton.textContent = "Launch Live Campaign";
    await loadCampaigns();
  }
});

refreshButton.addEventListener("click", loadCampaigns);

currencySelect.addEventListener("change", updateBudgetEstimate);
document.getElementById("campaignReward").addEventListener("input", updateBudgetEstimate);
document.getElementById("campaignMaxCompletions").addEventListener("input", updateBudgetEstimate);


async function handlePayPalReturn() {
  const params = new URLSearchParams(window.location.search);
  const paypalStatus = params.get("paypal");

  if (paypalStatus === "cancel") {
    showMessage(
      "PayPal checkout was cancelled. No service-fee payment was confirmed. Your campaign remains a draft.",
      true
    );
    window.history.replaceState({}, "", window.location.pathname);
    return;
  }

  if (paypalStatus !== "return") return;

  const campaignId = Number(params.get("campaign_id"));
  const orderId = params.get("token");

  if (!Number.isSafeInteger(campaignId) || campaignId <= 0 || !orderId) {
    showMessage("The PayPal return details are incomplete. Contact support before retrying payment.", true);
    return;
  }

  launchButton.disabled = true;
  launchButton.textContent = "Verifying payment...";
  showMessage("Verifying your PayPal service-fee payment. Please wait.");

  try {
    const result = await campaignRequest("/api/company/campaigns/capture", {
      method: "POST",
      body: JSON.stringify({campaignId, orderId})
    });

    showMessage(
      result.message ||
      "Payment verified. Your campaign is awaiting administrator review."
    );

    window.history.replaceState({}, "", window.location.pathname);
    await loadCampaigns();
  } catch (error) {
    showMessage(
      error.message || "Payment verification failed. Do not pay again until the payment status has been checked.",
      true
    );
  } finally {
    launchButton.disabled = false;
    launchButton.textContent = "Launch Live Campaign";
  }
}

addCurrencies();
updateBudgetEstimate();
handlePayPalReturn().then(loadCampaigns);
