import { CURRENCIES } from "./currency-registry.js";

const form = document.getElementById("campaignForm");
const currencySelect = document.getElementById("campaignCurrency");
const campaignList = document.getElementById("campaignList");
const campaignMessage = document.getElementById("campaignMessage");
const refreshButton = document.getElementById("refreshCampaigns");
const toggleSavedCampaignsButton = document.getElementById("toggleSavedCampaigns");
let editingCampaignId = null;

if (toggleSavedCampaignsButton && campaignList) {
  toggleSavedCampaignsButton.addEventListener("click", () => {
    campaignList.hidden = !campaignList.hidden;
    const expanded = !campaignList.hidden;
    toggleSavedCampaignsButton.textContent = expanded
      ? "Hide Campaigns"
      : "Show Campaigns";
    toggleSavedCampaignsButton.setAttribute("aria-expanded", String(expanded));
  });
}

const campaignFormModal = document.getElementById("campaignFormModal");

function openCampaignFormModal() {
  goToCampaignStep(1);
  campaignFormModal.hidden = false;
  document.body.style.overflow = "hidden";
  document.getElementById("campaignTitle").focus();
}

function closeCampaignFormModal() {
  campaignFormModal.hidden = true;
  document.body.style.overflow = "";
  document.getElementById("createAnotherCampaignButton").focus();
}

document.getElementById("closeCampaignFormModal").addEventListener("click", closeCampaignFormModal);

campaignFormModal.addEventListener("click", event => {
  if (event.target === campaignFormModal) closeCampaignFormModal();
});

document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !campaignFormModal.hidden) {
    closeCampaignFormModal();
  }
});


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
const digits = currencyInfo?.minorUnits ?? 2;

const valid = Number.isFinite(reward) && reward > 0 &&
Number.isInteger(completions) && completions > 0;

const total = valid ? reward * completions : 0;
const fee = total * 0.10;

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

document.getElementById("campaignTotalBudget").value =
valid ? total.toFixed(digits) : "";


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
["campaignPlatformFee", campaign.platform_fee_usd_minor],
["campaignEstimatedFee", campaign.platform_fee_usd_minor]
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

function editCampaign(campaign) {
  editingCampaignId = campaign.id;
  const fields = {
    campaignTitle: campaign.title,
    campaignDescription: campaign.description,
    campaignInstructions: campaign.instructions,
    campaignTargetUrl: campaign.target_url || "",
    campaignCurrency: campaign.currency,
    campaignReward: (Number(campaign.reward_per_completion_minor) / (10 ** (CURRENCIES.find(item => item.code === campaign.currency)?.minorUnits ?? 2))).toFixed(CURRENCIES.find(item => item.code === campaign.currency)?.minorUnits ?? 2),
    campaignMaxCompletions: campaign.max_completions,
    campaignTotalBudget: (Number(campaign.total_budget_minor) / (10 ** (CURRENCIES.find(item => item.code === campaign.currency)?.minorUnits ?? 2))).toFixed(CURRENCIES.find(item => item.code === campaign.currency)?.minorUnits ?? 2),
    campaignStartsAt: campaign.starts_at ? campaign.starts_at.slice(0, 16) : "",
    campaignEndsAt: campaign.ends_at ? campaign.ends_at.slice(0, 16) : ""
  };
  for (const [id, value] of Object.entries(fields)) {
    const field = document.getElementById(id);
    if (field) field.value = value;
  }

  let theme = {};
  try {
    theme = typeof campaign.theme_json === "string"
      ? JSON.parse(campaign.theme_json)
      : (campaign.theme_json || {});
  } catch {
    theme = {};
  }

    document.getElementById("campaignHeadingFont").value =
        theme.headingFont || theme.fontFamily || "Inter";
    document.getElementById("campaignBodyFont").value =
        theme.bodyFont || theme.fontFamily || "Inter";
    document.getElementById("campaignHeadingSize").value =
        theme.headingSize || "medium";
    document.getElementById("campaignBodySize").value =
        theme.bodySize || "normal";
    document.getElementById("campaignHeadingWeight").value =
        theme.headingWeight || "700";
    document.getElementById("campaignTextAlignment").value =
        theme.textAlignment || "left";
    document.getElementById("campaignLineSpacing").value =
        theme.lineSpacing || "normal";
  document.getElementById("campaignAccentColor").value =
    theme.accentColor || "#F5C542";
  document.getElementById("campaignBgColor").value =
    theme.bgColor || "#131826";
  document.getElementById("campaignTextColor").value =
    theme.textColor || "#FFFFFF";
  document.getElementById("campaignLogoUrl").value =
    theme.logoUrl || "";
  document.getElementById("campaignBannerUrl").value =
    theme.bannerUrl || "";

    ["campaignAccentColor", "campaignBgColor", "campaignTextColor"].forEach(id => {
  const control = document.querySelector(`[data-color-control="${id}"]`);
  const hidden = document.getElementById(id);
  if (!control || !hidden) return;
  const swatch = control.querySelector(".campaign-color-swatch");
  const hexInput = control.querySelector(".campaign-color-hex");
  if (swatch) swatch.style.backgroundColor = hidden.value;
  if (hexInput) hexInput.value = hidden.value;
});

updateCampaignImagePreview("campaignLogoUrl", "logo", theme.logoUrl || "");
    updateCampaignImagePreview("campaignBannerUrl", "banner", theme.bannerUrl || "");

  const logoPreview = document.getElementById("campaignPreviewLogo");
  if (theme.logoUrl) {
    const img = document.createElement("img");
    img.src = theme.logoUrl;
    img.alt = "Company logo";
    img.style.cssText = "max-width:90px;max-height:55px;object-fit:contain;";
    logoPreview.replaceChildren(img);
  } else {
    logoPreview.textContent = "Company logo preview";
  }

  document.getElementById("campaignPreviewBanner").style.backgroundImage =
    theme.bannerUrl ? `url("${theme.bannerUrl}")` : "";

  let savedQuestions = [];
  try {
    savedQuestions = typeof campaign.questions_json === "string"
      ? JSON.parse(campaign.questions_json)
      : (campaign.questions_json || []);
  } catch {
    savedQuestions = [];
  }

  campaignQuestions = Array.isArray(savedQuestions)
    ? savedQuestions.map(question => ({
        text: question.text || "",
        type: question.type || "multiple_choice",
        options: Array.isArray(question.options) ? question.options : [],
        imageUrl: question.imageUrl || null
      }))
    : [];

  renderCampaignQuestions();
  updateCampaignLivePreview();
  updateBudgetEstimate();
  showMessage("Editing saved draft. Save your changes when ready.");
  openCampaignFormModal();
}

function renderCampaigns(campaigns) {
  campaignList.replaceChildren();

  if (!campaigns.length) {
    const empty = document.createElement("p");
    empty.textContent = "You have not created any campaigns yet.";
    campaignList.appendChild(empty);
    return;
  }

  const statusLabels = {
    draft: "Draft - Saved, Not Launched",
    payment_pending: "Payment Pending - Awaiting Service-Fee Payment",
    pending_review: "Pending Review - Payment Verified, Awaiting Admin Approval",
    approved: "Approved - Approved by Admin",
    published: "Published - Visible to Users",
    rejected: "Rejected - Contact EVERREACH Support",
    completed: "Completed - Campaign Finished"
  };

  function openCampaign(campaign) {
    const overlay = document.createElement("div");
    overlay.className = "campaign-modal-backdrop";

    const modal = document.createElement("section");
    modal.className = "campaign-modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-labelledby", "campaignModalTitle");

    const header = document.createElement("div");
    header.className = "campaign-modal-header";

    const title = document.createElement("h3");
    title.id = "campaignModalTitle";
    title.textContent = campaign.title || "Campaign details";

    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.className = "campaign-modal-close";
    closeButton.textContent = "×";
    closeButton.setAttribute("aria-label", "Close campaign details");

    function closeModal() {
      overlay.remove();
      document.removeEventListener("keydown", handleEscape);
    }

    function handleEscape(event) {
      if (event.key === "Escape") closeModal();
    }

    closeButton.addEventListener("click", closeModal);
    overlay.addEventListener("click", event => {
      if (event.target === overlay) closeModal();
    });
    document.addEventListener("keydown", handleEscape);

    header.append(title, closeButton);

    const details = document.createElement("div");
    details.className = "campaign-modal-details";

    function addDetail(label, value) {
      const item = document.createElement("div");
      item.className = "campaign-modal-detail";

      const name = document.createElement("span");
      name.textContent = label;

      const content = document.createElement("strong");
      content.textContent = value || "Not provided";

      item.append(name, content);
      details.appendChild(item);
    }

    addDetail("Description", campaign.description);
    addDetail(
      "Reward per completion",
      formatMoney(campaign.reward_per_completion_minor, campaign.currency)
    );
    addDetail("Maximum completions", String(campaign.max_completions));
    addDetail(
      "Status",
      statusLabels[campaign.status] || "Under Review"
    );

    if (campaign.total_budget_minor != null) {
      addDetail(
        "Campaign budget",
        formatMoney(campaign.total_budget_minor, campaign.currency)
      );
    }

    if (campaign.instructions) {
      addDetail("Instructions", campaign.instructions);
    }

    if (campaign.target_url) {
      addDetail("Target URL", campaign.target_url);
    }

    const actions = document.createElement("div");
    actions.className = "campaign-modal-actions";

    function makeAction(label, symbol, className, handler) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = className;
      button.textContent = `${symbol} ${label}`;
      button.addEventListener("click", event => handler(button, event));
      actions.appendChild(button);
      return button;
    }

    if (campaign.status === "draft") {
      makeAction("Launch", "↗", "campaign-modal-launch", async button => {
        button.disabled = true;
        button.textContent = "Preparing checkout...";
        clearMessage();
        closeModal();

        try {
          const checkout = await campaignRequest("/api/company/campaigns/checkout", {
            method: "POST",
            body: JSON.stringify({ campaignId: campaign.id })
          });

          if (checkout.approved === true && checkout.orderId) {
            const result = await campaignRequest("/api/company/campaigns/capture", {
              method: "POST",
              body: JSON.stringify({
                campaignId: campaign.id,
                orderId: checkout.orderId
              })
            });
            showMessage(result.message || "Your 10% service-fee payment has been verified. Waiting for Admin Approval.");
            await loadCampaigns();
            return;
          }

          if (!checkout.approvalUrl || !checkout.approvalUrl.startsWith("https://")) {
            throw new Error("The payment process could not be started. Please try again.");
          }

          window.location.assign(checkout.approvalUrl);
        } catch (error) {
          showMessage(error.message || "Could not start checkout.", true);
          await loadCampaigns();
        }
      });

      makeAction("Edit", "✎", "campaign-modal-edit", () => {
        closeModal();
        editCampaign(campaign);
      });

      makeAction("Delete", "×", "campaign-modal-delete", async button => {
        if (!window.confirm("Delete this saved campaign draft?")) return;

        button.disabled = true;

        try {
          const result = await campaignRequest("/api/company/campaigns/delete", {
            method: "POST",
            body: JSON.stringify({ campaignId: campaign.id })
          });
          closeModal();
          showMessage(result.message || "Draft deleted.");
          await loadCampaigns();
        } catch (error) {
          showMessage(error.message || "Could not delete this draft.", true);
          button.disabled = false;
        }
      });
    }

    modal.append(header, details);

    if (campaign.status === "draft") {
      modal.appendChild(actions);
    }

    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    closeButton.focus();
  }

  for (const campaign of campaigns) {
    const card = document.createElement("article");
    card.className = "campaign-item campaign-item-clickable";
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.setAttribute("aria-label", `View campaign: ${campaign.title}`);

    const heading = document.createElement("h4");
    heading.textContent = campaign.title || "Untitled campaign";

    const status = document.createElement("p");
    status.className = "campaign-card-status";
    status.textContent = statusLabels[campaign.status] || "Under Review";

    const reward = document.createElement("p");
    reward.textContent =
      `Reward: ${formatMoney(campaign.reward_per_completion_minor, campaign.currency)}`;

    const openButton = document.createElement("button");
    openButton.type = "button";
    openButton.className = "campaign-button";
    openButton.textContent = "Open to See";
    openButton.addEventListener("click", event => {
      event.stopPropagation();
      openCampaign(campaign);
    });

    card.append(heading, status, reward, openButton);

    card.addEventListener("click", () => openCampaign(campaign));
    card.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openCampaign(campaign);
      }
    });

    campaignList.appendChild(card);
  }
}

function renderApprovedCampaignPackages(campaigns) {
  const container = document.getElementById("approvedCampaignPackagesList");
  const empty = document.getElementById("approvedCampaignPackagesEmpty");

  if (!container) return;

  container.replaceChildren();

  if (!campaigns.length) {
    if (empty) empty.hidden = false;
    return;
  }

  if (empty) empty.hidden = true;

  campaigns.forEach(campaign => {
    const card = document.createElement("div");
    card.className = "performance-campaign-placeholder";

    const heading = document.createElement("strong");
    heading.textContent = campaign.title || "Untitled campaign";

    const count = document.createElement("p");
    count.textContent =
      `Approved participants: ${Number(campaign.approved_participants || 0).toLocaleString()}`;

    card.append(heading, count);
    container.appendChild(card);
  });
}

function renderRejectedCampaignPackages(campaigns) {
  const container = document.getElementById("rejectedCampaignPackagesList");
  const empty = document.getElementById("rejectedCampaignPackagesEmpty");

  if (!container) return;

  container.replaceChildren();

  if (!campaigns.length) {
    if (empty) empty.hidden = false;
    return;
  }

  if (empty) empty.hidden = true;

  campaigns.forEach(campaign => {
    const card = document.createElement("div");
    card.className = "performance-campaign-placeholder";

    const heading = document.createElement("strong");
    heading.textContent = campaign.title || "Untitled campaign";

    const reason = document.createElement("p");
    reason.textContent =
      `Admin rejection reason: ${campaign.rejection_reason || "No rejection reason recorded."}`;

    card.append(heading, reason);
    container.appendChild(card);
  });
}

async function loadCampaignPerformanceDetails() {
  try {
    const result = await campaignRequest(
      "/api/company/campaign-performance-details"
    );

    renderApprovedCampaignPackages(result.approvedCampaigns || []);
    renderRejectedCampaignPackages(result.rejectedCampaigns || []);
  } catch (error) {
    showMessage(
      error.message || "Could not load campaign performance reports.",
      true
    );
  }
}

const approvedPackagesPanel = document.getElementById("approvedCampaignPackages");
const rejectedPackagesPanel = document.getElementById("rejectedCampaignPackages");
const openApprovedPackagesButton = document.getElementById("openApprovedCampaignPackages");
const openRejectedPackagesButton = document.getElementById("openRejectedCampaignPackages");
const hideApprovedPackagesButton = document.getElementById("hideApprovedCampaignPackages");
const hideRejectedPackagesButton = document.getElementById("hideRejectedCampaignPackages");

function closeCampaignPerformanceReports() {
  if (approvedPackagesPanel) approvedPackagesPanel.hidden = true;
  if (rejectedPackagesPanel) rejectedPackagesPanel.hidden = true;

  if (openApprovedPackagesButton) {
    openApprovedPackagesButton.setAttribute("aria-expanded", "false");
  }

  if (openRejectedPackagesButton) {
    openRejectedPackagesButton.setAttribute("aria-expanded", "false");
  }
}

if (openApprovedPackagesButton && approvedPackagesPanel) {
  openApprovedPackagesButton.addEventListener("click", () => {
    closeCampaignPerformanceReports();
    approvedPackagesPanel.hidden = false;
    openApprovedPackagesButton.setAttribute("aria-expanded", "true");
    approvedPackagesPanel.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

if (openRejectedPackagesButton && rejectedPackagesPanel) {
  openRejectedPackagesButton.addEventListener("click", () => {
    closeCampaignPerformanceReports();
    rejectedPackagesPanel.hidden = false;
    openRejectedPackagesButton.setAttribute("aria-expanded", "true");
    rejectedPackagesPanel.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

if (hideApprovedPackagesButton) {
  hideApprovedPackagesButton.addEventListener("click", closeCampaignPerformanceReports);
}

if (hideRejectedPackagesButton) {
  hideRejectedPackagesButton.addEventListener("click", closeCampaignPerformanceReports);
}

async function loadCampaignPerformance() {
  const fields = {
    approvedCampaigns: document.getElementById("performanceApprovedCampaigns"),
    approvedParticipants: document.getElementById("performanceApprovedParticipants"),
    rejectedCampaigns: document.getElementById("performanceRejectedCampaigns"),
    pendingReview: document.getElementById("performancePendingReview")
  };

  Object.values(fields).forEach(field => {
    if (field) field.textContent = "...";
  });

  try {
    const result = await campaignRequest("/api/company/campaign-performance");
    const performance = result.performance || {};

    Object.entries(fields).forEach(([key, field]) => {
      if (field) {
        field.textContent = Number(performance[key] || 0).toLocaleString();
      }
    });
  } catch (error) {
    Object.values(fields).forEach(field => {
      if (field) field.textContent = "--";
    });
    showMessage(error.message || "Could not load campaign performance.", true);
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
  submitButton.textContent = editingCampaignId ? "Updating..." : "Saving...";

  const payload = {
    title: document.getElementById("campaignTitle").value.trim(),
    description: document.getElementById("campaignDescription").value.trim(),
    instructions: document.getElementById("campaignInstructions").value.trim(),
    targetUrl: document.getElementById("campaignTargetUrl").value.trim(),
    currency: currencySelect.value,
    rewardPerCompletion: document.getElementById("campaignReward").value,
    maxCompletions: document.getElementById("campaignMaxCompletions").value,
    totalBudget: document.getElementById("campaignTotalBudget").value,
    startsAt: document.getElementById("campaignStartsAt").value,
    endsAt: document.getElementById("campaignEndsAt").value,
  theme: {
            fontFamily: document.getElementById("campaignHeadingFont").value,
            headingFont: document.getElementById("campaignHeadingFont").value,
            bodyFont: document.getElementById("campaignBodyFont").value,
            headingSize: document.getElementById("campaignHeadingSize").value,
            bodySize: document.getElementById("campaignBodySize").value,
            headingWeight: document.getElementById("campaignHeadingWeight").value,
            textAlignment: document.getElementById("campaignTextAlignment").value,
            lineSpacing: document.getElementById("campaignLineSpacing").value,
            accentColor: document.getElementById("campaignAccentColor").value,
            bgColor: document.getElementById("campaignBgColor").value,
            textColor: document.getElementById("campaignTextColor").value,
            logoUrl: document.getElementById("campaignLogoUrl").value || null,
            bannerUrl: document.getElementById("campaignBannerUrl").value || null
  },
  questions: collectCampaignQuestions()
  };

  try {
    const editingId = editingCampaignId;
    const result = await campaignRequest(
      editingId ? "/api/company/campaigns/update" : "/api/company/campaigns",
      {
        method: "POST",
        body: JSON.stringify(editingId ? { ...payload, campaignId: editingId } : payload)
      }
    );

    editingCampaignId = null;
    form.reset();
  campaignQuestions = [];
  renderCampaignQuestions();
    currencySelect.value = "USD";
    updateBudgetEstimate();
    displayVerifiedUsd(result.campaign);
    showMessage(result.message || "Campaign draft saved successfully.");
    await loadCampaigns();
closeCampaignFormModal();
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
    totalBudget: document.getElementById("campaignTotalBudget").value,
    startsAt: document.getElementById("campaignStartsAt").value,
    endsAt: document.getElementById("campaignEndsAt").value,
  theme: {
            fontFamily: document.getElementById("campaignHeadingFont").value,
            headingFont: document.getElementById("campaignHeadingFont").value,
            bodyFont: document.getElementById("campaignBodyFont").value,
            headingSize: document.getElementById("campaignHeadingSize").value,
            bodySize: document.getElementById("campaignBodySize").value,
            headingWeight: document.getElementById("campaignHeadingWeight").value,
            textAlignment: document.getElementById("campaignTextAlignment").value,
            lineSpacing: document.getElementById("campaignLineSpacing").value,
            accentColor: document.getElementById("campaignAccentColor").value,
            bgColor: document.getElementById("campaignBgColor").value,
            textColor: document.getElementById("campaignTextColor").value,
            logoUrl: document.getElementById("campaignLogoUrl").value || null,
            bannerUrl: document.getElementById("campaignBannerUrl").value || null
  },
  questions: collectCampaignQuestions()
  };

  try {
    const editingId = editingCampaignId;

    const saved = await campaignRequest(
      editingId ? "/api/company/campaigns/update" : "/api/company/campaigns",
      {
        method: "POST",
        body: JSON.stringify(
          editingId ? { ...payload, campaignId: editingId } : payload
        )
      }
    );

    const campaignId = saved.campaign && saved.campaign.id;

    if (!Number.isSafeInteger(campaignId) || campaignId <= 0) {
      throw new Error("Campaign was saved, but its ID could not be confirmed. Refresh your campaigns.");
    }

    editingCampaignId = null;
    displayVerifiedUsd(saved.campaign);

    showMessage(
      "Verified service fee: " +
      formatMoney(saved.campaign.platform_fee_usd_minor, "USD") +
      ". Preparing EVERREACH service-fee payment..."
    );

    const checkout = await campaignRequest("/api/company/campaigns/checkout", {
      method: "POST",
      body: JSON.stringify({ campaignId })
    });

    if (checkout.approved === true && checkout.orderId) {
const result = await campaignRequest("/api/company/campaigns/capture", {
method: "POST",
body: JSON.stringify({ campaignId, orderId: checkout.orderId })
});
showMessage(result.message || "Your 10% service-fee payment has been verified. Waiting for Admin Approval.");
await loadCampaigns();
      closeCampaignFormModal();
launchButton.disabled = false;
launchButton.textContent = "Launch Live Campaign";
return;
}

if (!checkout.approvalUrl || !checkout.approvalUrl.startsWith("https://")) {
      throw new Error("The payment process could not be started. Please try again. Your campaign remains a draft.");
    }

    window.location.assign(checkout.approvalUrl);
  } catch (error) {
    showMessage(error.message || "Could not start checkout.", true);
    launchButton.disabled = false;
    launchButton.textContent = "Launch Live Campaign";
    await loadCampaigns();
  }
});

document.getElementById("createAnotherCampaignButton").addEventListener("click", () => {
  editingCampaignId = null;
  form.reset();
  campaignQuestions = [];
  renderCampaignQuestions();
  currencySelect.value = "USD";
  updateBudgetEstimate();
  displayVerifiedUsd(null);
  clearMessage();
  openCampaignFormModal();
});

document.getElementById("createAnotherCampaignButton").addEventListener("click", () => {
  editingCampaignId = null;
  form.reset();
  campaignQuestions = [];
  renderCampaignQuestions();
  currencySelect.value = "USD";
  updateBudgetEstimate();
  displayVerifiedUsd(null);
  clearMessage();
  openCampaignFormModal();
});

refreshButton.addEventListener("click", () => {
  loadCampaigns();
  loadCampaignPerformance();
 loadCampaignPerformanceDetails();
});

currencySelect.addEventListener("change", updateBudgetEstimate);
document.getElementById("campaignReward").addEventListener("input", updateBudgetEstimate);
document.getElementById("campaignMaxCompletions").addEventListener("input", updateBudgetEstimate);
document.getElementById("campaignTotalBudget").addEventListener("input", updateBudgetEstimate);


async function handlePayPalReturn() {
  const params = new URLSearchParams(window.location.search);
  const paypalStatus = params.get("paypal");

  if (paypalStatus === "cancel") {
    showMessage(
      "Payment was not completed. Your campaign remains a draft.",
      true
    );
    window.history.replaceState({}, "", window.location.pathname);
    return;
  }

  if (paypalStatus !== "return") return;

  const campaignId = Number(params.get("campaign_id"));
  const orderId = params.get("token");

  if (!Number.isSafeInteger(campaignId) || campaignId <= 0 || !orderId) {
    showMessage("Payment verification details are incomplete. Please contact EVERREACH support.", true);
    return;
  }

  launchButton.disabled = true;
  launchButton.textContent = "Verifying payment...";
  showMessage("Verifying your EVERREACH service-fee payment. Please wait.");

  try {
    const result = await campaignRequest("/api/company/campaigns/capture", {
      method: "POST",
      body: JSON.stringify({campaignId, orderId})
    });

    showMessage(
      result.message ||
      "10% Payment Verification Pending — Waiting for Admin Approval."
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



const campaignImagePreviewUrls = {};

function updateCampaignImageFileInfo(previewType, file) {
  const isLogo = previewType === "logo";
  const info = document.getElementById(
    isLogo ? "campaignLogoFileInfo" : "campaignBannerFileInfo"
  );
  const label = document.querySelector(
    `.campaign-upload-choice[for="${isLogo ? "campaignLogoFile" : "campaignBannerFile"}"]`
  );

  if (info) {
    info.textContent = file
      ? `${file.name} · ${(file.size / 1024).toFixed(1)} KB`
      : isLogo ? "No logo selected" : "No cover selected";
    info.title = file ? file.name : "";
  }

  if (label) {
    label.textContent = file
      ? isLogo ? "Replace logo" : "Replace cover"
      : isLogo ? "Upload logo" : "Upload cover";
  }
}

function updateCampaignImagePreview(urlFieldId, previewType, url) {
  const isLogo = previewType === "logo";
  const thumb = document.getElementById(
    isLogo ? "campaignLogoThumb" : "campaignBannerThumb"
  );

  if (thumb) {
    thumb.replaceChildren();

    if (url) {
      const img = document.createElement("img");
      img.src = url;
      img.alt = isLogo ? "Company logo" : "Campaign cover";
      thumb.appendChild(img);
    } else {
      thumb.textContent = isLogo ? "LOGO" : "COVER";
    }
  }

  if (isLogo) {
    const preview = document.getElementById("campaignPreviewLogo");
    if (preview) {
      preview.replaceChildren();

      if (url) {
        const img = document.createElement("img");
        img.src = url;
        img.alt = "Company logo";
        img.style.cssText = "max-width:90px;max-height:55px;object-fit:contain;";
        preview.appendChild(img);
      } else {
        preview.textContent = "Company logo preview";
      }
    }
  } else {
    const banner = document.getElementById("campaignPreviewBanner");
    if (banner) {
      banner.style.backgroundImage = url ? `url("${url}")` : "";
    }
  }
}

async function uploadCampaignImage(file, urlFieldId, previewType) {
  if (!file) {
    showMessage("No image was selected.", true);
    return;
  }

  if (!["image/png", "image/jpeg"].includes(file.type)) {
    showMessage("Please select a PNG or JPG image.", true);
    return;
  }

  if (file.size > 5 * 1024 * 1024) {
    showMessage("Image must be 5MB or smaller.", true);
    return;
  }

  const oldPreviewUrl = campaignImagePreviewUrls[previewType];
  if (oldPreviewUrl) {
    URL.revokeObjectURL(oldPreviewUrl);
  }

  const localPreviewUrl = URL.createObjectURL(file);
  campaignImagePreviewUrls[previewType] = localPreviewUrl;

  document.getElementById(urlFieldId).value = "";
  updateCampaignImagePreview(urlFieldId, previewType, localPreviewUrl);
  updateCampaignImageFileInfo(previewType, file);
  showMessage("Image selected. Uploading now...");

  const formData = new FormData();
  formData.append("file", file);

  try {
    const response = await fetch("/api/company/campaign-media/upload", {
      method: "POST",
      credentials: "same-origin",
      body: formData
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok || !data.ok || !data.url) {
      throw new Error(data.error || `Image upload failed (HTTP ${response.status}).`);
    }

    document.getElementById(urlFieldId).value = data.url;

    URL.revokeObjectURL(localPreviewUrl);
    delete campaignImagePreviewUrls[previewType];

    updateCampaignImagePreview(urlFieldId, previewType, data.url);
    showMessage("Image uploaded successfully.");
  } catch (error) {
    console.error("Campaign image upload error:", error);
    showMessage(
      `${error.message || "Image upload failed."} Your preview is still visible. Please try again.`,
      true
    );
  }
}

document.getElementById("campaignLogoFile")?.addEventListener("change", event => {
  uploadCampaignImage(event.target.files[0], "campaignLogoUrl", "logo");
});

document.getElementById("campaignBannerFile")?.addEventListener("change", event => {
  uploadCampaignImage(event.target.files[0], "campaignBannerUrl", "banner");
});

document.querySelectorAll("[data-clear-image]").forEach(button => {
  button.addEventListener("click", () => {
    const type = button.dataset.clearImage;
    const isLogo = type === "logo";
    const fileId = isLogo ? "campaignLogoFile" : "campaignBannerFile";
    const urlId = isLogo ? "campaignLogoUrl" : "campaignBannerUrl";

    const oldPreviewUrl = campaignImagePreviewUrls[type];
    if (oldPreviewUrl) {
      URL.revokeObjectURL(oldPreviewUrl);
      delete campaignImagePreviewUrls[type];
    }

    document.getElementById(fileId).value = "";
    document.getElementById(urlId).value = "";
    updateCampaignImagePreview(urlId, type, "");
    updateCampaignImageFileInfo(type, null);

    showMessage(isLogo ? "Company logo removed." : "Cover photo removed.");
  });
});

let campaignQuestions = [];

function renderCampaignQuestions() {
  const container = document.getElementById("campaignQuestions");
  if (!container) return;

  container.replaceChildren();

  campaignQuestions.forEach((question, index) => {
    const card = document.createElement("div");
    card.style.cssText = "padding:14px;margin:12px 0;border:1px solid var(--border);border-radius:10px;";

    card.innerHTML = `
      <div style="display:flex;justify-content:space-between;gap:10px;align-items:center;">
        <strong>Question ${index + 1}</strong>
        <button type="button" data-remove-question="${index}">Remove</button>
      </div>
      <label>Question text</label>
      <textarea data-question-text="${index}" maxlength="500"
        placeholder="Enter your question"></textarea>
      <label>Question type</label>
      <select data-question-type="${index}">
        <option value="multiple_choice">Multiple Choice</option>
        <option value="star_rating">Star Rating (1–5)</option>
        <option value="short_text">Short Text</option>
      </select>
      <div data-options-wrap="${index}">
        <label>Answer options (one per line, 2–10 options)</label>
        <textarea data-question-options="${index}"
          placeholder="Option 1&#10;Option 2"></textarea>
      </div>
      <label>Optional question image (PNG/JPG)</label>
      <input type="file" accept="image/png,image/jpeg" data-question-image="${index}">
      <input type="hidden" data-question-image-url="${index}">
      <small data-question-upload-status="${index}"></small>
    `;

    container.appendChild(card);

    card.querySelector(`[data-question-text="${index}"]`).value =
      question.text || "";

    card.querySelector(`[data-question-type="${index}"]`).value =
      question.type || "multiple_choice";

    card.querySelector(`[data-question-options="${index}"]`).value =
      (question.options || []).join("\n");

    card.querySelector(`[data-question-image-url="${index}"]`).value =
      question.imageUrl || "";

    card.querySelector(`[data-question-type="${index}"]`).addEventListener("change", event => {
      const wrap = card.querySelector(`[data-options-wrap="${index}"]`);
      wrap.hidden = event.target.value !== "multiple_choice";
    });

    card.querySelector(`[data-question-type="${index}"]`).dispatchEvent(
      new Event("change")
    );

    card.querySelector(`[data-remove-question="${index}"]`).addEventListener("click", () => {
      campaignQuestions = collectCampaignQuestions();
      campaignQuestions.splice(index, 1);
      renderCampaignQuestions();
    });

    card.querySelector(`[data-question-image="${index}"]`).addEventListener("change", async event => {
      const file = event.target.files[0];
      if (!file) return;

      const status = card.querySelector(`[data-question-upload-status="${index}"]`);
      status.textContent = "Uploading image...";

      try {
        const formData = new FormData();
        formData.append("file", file);

        const response = await fetch("/api/company/campaign-media/upload", {
          method: "POST",
          credentials: "same-origin",
          body: formData
        });

        const data = await response.json().catch(() => ({}));

        if (!response.ok || !data.ok || !data.url) {
          throw new Error(data.error || "Question image upload failed.");
        }

        card.querySelector(`[data-question-image-url="${index}"]`).value = data.url;
        status.textContent = "Image uploaded successfully.";
      } catch (error) {
        status.textContent = error.message || "Image upload failed.";
      }
    });
  });

  const addButton = document.getElementById("addCampaignQuestion");
  if (addButton) {
    addButton.textContent = `+ Add Question ${campaignQuestions.length + 1}`;
  }
}

function collectCampaignQuestions() {
  const container = document.getElementById("campaignQuestions");
  if (!container) return [];

  return Array.from(container.children).map(card => {
    const text = card.querySelector("[data-question-text]").value.trim();
    const type = card.querySelector("[data-question-type]").value;
    const optionsText = card.querySelector("[data-question-options]").value;

    return {
      text,
      type,
      options: type === "multiple_choice"
        ? optionsText.split("\n").map(option => option.trim()).filter(Boolean)
        : [],
      imageUrl: card.querySelector("[data-question-image-url]").value || null
    };
  });
}

document.getElementById("addCampaignQuestion")?.addEventListener("click", () => {
  campaignQuestions = collectCampaignQuestions();
  campaignQuestions.push({
    text: "",
    type: "multiple_choice",
    options: [],
    imageUrl: null
  });

  renderCampaignQuestions();
});

renderCampaignQuestions();

let activeCampaignStep = 1;

function goToCampaignStep(step) {
  activeCampaignStep = Math.max(1, Math.min(4, step));

  document.querySelectorAll("[data-step-panel]").forEach(panel => {
    panel.style.display =
      Number(panel.dataset.stepPanel) === activeCampaignStep ? "" : "none";
  });

  document.querySelectorAll(".campaign-builder-step").forEach(tab => {
    const active = Number(tab.dataset.step) === activeCampaignStep;
    tab.classList.toggle("active", active);

    if (active) {
      tab.setAttribute("aria-current", "step");
    } else {
      tab.removeAttribute("aria-current");
    }
  });

  if (activeCampaignStep === 4) {
    updateCampaignReview();
  }
}


document.querySelectorAll(".campaign-builder-step").forEach(tab => {
  tab.setAttribute("role", "button");
  tab.setAttribute("tabindex", "0");
  tab.style.cursor = "pointer";

  const openStep = () => {
    const step = Number(tab.dataset.step);
    if (step >= 1 && step <= 4) {
      goToCampaignStep(step);
    }
  };

  tab.addEventListener("click", openStep);

  tab.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openStep();
    }
  });
});

document.querySelectorAll("[data-step-next]").forEach(button => {
  button.addEventListener("click", () => {
    const panel = document.querySelector(
      `[data-step-panel="${activeCampaignStep}"]`
    );

    if (panel) {
      const requiredFields = panel.querySelectorAll(
        "input[required], select[required], textarea[required]"
      );

      for (const field of requiredFields) {
        if (!field.checkValidity()) {
          field.reportValidity();
          return;
        }
      }
    }

    goToCampaignStep(activeCampaignStep + 1);
  });
});

document.querySelectorAll("[data-step-back]").forEach(button => {
  button.addEventListener("click", () => {
    goToCampaignStep(activeCampaignStep - 1);
  });
});

goToCampaignStep(1);

function updateCampaignReview() {
  const summary = document.getElementById("campaignReviewSummary");
  if (!summary) return;

  summary.replaceChildren();

  function addLine(label, value) {
    const p = document.createElement("p");
    const strong = document.createElement("strong");
    strong.textContent = label;
    p.append(strong, document.createTextNode(" " + (value || "—")));
    summary.appendChild(p);
  }

  addLine("Campaign title:", document.getElementById("campaignTitle").value.trim());
  addLine("Description:", document.getElementById("campaignDescription").value.trim());
  addLine("Instructions:", document.getElementById("campaignInstructions").value.trim());
  addLine("Currency:", currencySelect.value);
  addLine("Reward per completion:", document.getElementById("campaignReward").value);
  addLine("Maximum completions:", document.getElementById("campaignMaxCompletions").value);
  addLine("Total budget:", document.getElementById("campaignTotalBudget").value);
  addLine("Start date:", document.getElementById("campaignStartsAt").value);
  addLine("End date:", document.getElementById("campaignEndsAt").value);

  const questions = collectCampaignQuestions();
  const heading = document.createElement("h4");
  heading.textContent = `Survey questions (${questions.length})`;
  summary.appendChild(heading);

  questions.forEach((question, index) => {
    const item = document.createElement("p");
    const typeLabels = {
      multiple_choice: "Multiple Choice",
      star_rating: "Star Rating (1–5)",
      short_text: "Short Text"
    };

    item.textContent =
      `${index + 1}. ${question.text || "Untitled question"} — ` +
      (typeLabels[question.type] || question.type);

    summary.appendChild(item);

    if (question.type === "multiple_choice" && question.options.length) {
      const options = document.createElement("small");
      options.textContent = "Options: " + question.options.join(", ");
      summary.appendChild(options);
    }
  });

  if (!questions.length) {
    addLine("Survey:", "No questions added yet.");
  }
}


// EVERREACH custom campaign color picker
let activeCampaignColorId = null;
let originalCampaignColor = "";
let draftCampaignColor = "#F5B82E";

const campaignColorPopover = document.getElementById("campaignColorPopover");
const campaignColorHex = document.getElementById("campaignColorHex");
const campaignColorHue = document.getElementById("campaignColorHue");
const campaignColorShade = document.getElementById("campaignColorShade");
const campaignColorContrast = document.getElementById("campaignColorContrast");

function validCampaignHex(value) {
  return /^#[0-9A-Fa-f]{6}$/.test(value);
}

function campaignHexToRgb(hex) {
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16)
  };
}

function campaignRgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let h = 0;
  let sat = 0;
  const light = (max + min) / 2;

  if (delta) {
    sat = delta / (1 - Math.abs(2 * light - 1));
    if (max === r) h = 60 * (((g - b) / delta) % 6);
    else if (max === g) h = 60 * ((b - r) / delta + 2);
    else h = 60 * ((r - g) / delta + 4);
  }

  return { h: (h + 360) % 360, s: sat * 100, l: light * 100 };
}

function campaignHslToHex(h, s, l) {
  s /= 100;
  l /= 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs((h / 60) % 2 - 1));
  const m = l - c / 2;
  let rgb;

  if (h < 60) rgb = [c, x, 0];
  else if (h < 120) rgb = [x, c, 0];
  else if (h < 180) rgb = [0, c, x];
  else if (h < 240) rgb = [0, x, c];
  else if (h < 300) rgb = [x, 0, c];
  else rgb = [c, 0, x];

  return "#" + rgb.map(v =>
    Math.round((v + m) * 255).toString(16).padStart(2, "0")
  ).join("").toUpperCase();
}

function campaignLuminance(hex) {
  const rgb = campaignHexToRgb(hex);
  const values = [rgb.r, rgb.g, rgb.b].map(v => {
    v /= 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2];
}

function campaignContrastRatio(a, b) {
  const one = campaignLuminance(a);
  const two = campaignLuminance(b);
  return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
}

function updateCampaignColorContrast(hex) {
  if (!campaignColorContrast || !activeCampaignColorId) return;

  const bg = document.getElementById("campaignBgColor").value;
  const text = document.getElementById("campaignTextColor").value;
  let ratio;

  if (activeCampaignColorId === "campaignTextColor") {
    ratio = campaignContrastRatio(hex, bg);
  } else if (activeCampaignColorId === "campaignBgColor") {
    ratio = campaignContrastRatio(text, hex);
  } else {
    ratio = campaignContrastRatio("#171717", hex);
  }

  const good = ratio >= 4.5;
  campaignColorContrast.classList.toggle("low", !good);
  campaignColorContrast.textContent = good
    ? `Good Contrast ✓ (${ratio.toFixed(2)}:1)`
    : `Low Contrast ⚠️ (${ratio.toFixed(2)}:1)`;
}

function setCampaignColorDraft(hex) {
  if (!validCampaignHex(hex)) return;

  draftCampaignColor = hex.toUpperCase();
  campaignColorHex.value = draftCampaignColor;

  const rgb = campaignHexToRgb(draftCampaignColor);
  const hsl = campaignRgbToHsl(rgb.r, rgb.g, rgb.b);

  campaignColorHue.value = Math.round(hsl.h);
  campaignColorShade.value = Math.round(hsl.l);

  updateCampaignColorContrast(draftCampaignColor);
}

function openCampaignColorPicker(control) {
  if (!campaignColorPopover || !control) return;

  activeCampaignColorId = control.dataset.colorControl;
  const hidden = document.getElementById(activeCampaignColorId);
  if (!hidden) return;

  originalCampaignColor = hidden.value;
  setCampaignColorDraft(hidden.value);
  campaignColorPopover.hidden = false;
}

function closeCampaignColorPicker() {
  if (campaignColorPopover) campaignColorPopover.hidden = true;
  activeCampaignColorId = null;
}

document.querySelectorAll(".campaign-color-control").forEach(control => {
  const swatch = control.querySelector(".campaign-color-swatch");
  const open = control.querySelector(".campaign-color-open");
  const hidden = document.getElementById(control.dataset.colorControl);
  const hexInput = control.querySelector(".campaign-color-hex");

  function syncControl() {
    if (!hidden) return;
    if (swatch) swatch.style.backgroundColor = hidden.value;
    if (hexInput) hexInput.value = hidden.value;
  }

  if (swatch) swatch.addEventListener("click", () => openCampaignColorPicker(control));
  if (open) open.addEventListener("click", () => openCampaignColorPicker(control));

  if (hexInput && hidden) {
    hexInput.addEventListener("change", () => {
      const value = hexInput.value.trim();
      if (!validCampaignHex(value)) {
        hexInput.value = hidden.value;
        return;
      }
      hidden.value = value.toUpperCase();
      syncControl();
      updateCampaignLivePreview();
    });
  }

  syncControl();
});

if (campaignColorPopover) {
  campaignColorPopover.querySelectorAll("[data-color]").forEach(button => {
    button.addEventListener("click", () => setCampaignColorDraft(button.dataset.color));
  });
}

// EVERREACH brand accent preset buttons
document.querySelectorAll(".campaign-brand-presets [data-color]").forEach(button => {
  button.addEventListener("click", () => {
    const hidden = document.getElementById("campaignAccentColor");
    const control = document.querySelector('[data-color-control="campaignAccentColor"]');
    const hex = button.dataset.color;

    if (!hidden || !control || !validCampaignHex(hex)) return;

    hidden.value = hex.toUpperCase();

    const swatch = control.querySelector(".campaign-color-swatch");
    const hexInput = control.querySelector(".campaign-color-hex");

    if (swatch) swatch.style.backgroundColor = hidden.value;
    if (hexInput) hexInput.value = hidden.value;

    updateCampaignLivePreview();
  });
});

if (campaignColorHex) {
  campaignColorHex.addEventListener("input", () => {
    const value = campaignColorHex.value.trim();
    if (validCampaignHex(value)) setCampaignColorDraft(value);
  });
}

if (campaignColorHue && campaignColorShade) {
  function updateFromCampaignSliders() {
    const hex = campaignHslToHex(
      Number(campaignColorHue.value),
      75,
      Number(campaignColorShade.value)
    );
    setCampaignColorDraft(hex);
  }

  campaignColorHue.addEventListener("input", updateFromCampaignSliders);
  campaignColorShade.addEventListener("input", updateFromCampaignSliders);
}

if (campaignColorPopover) {
  document.getElementById("campaignColorApply")?.addEventListener("click", () => {
    if (!activeCampaignColorId || !validCampaignHex(draftCampaignColor)) return;

    const hidden = document.getElementById(activeCampaignColorId);
    const control = document.querySelector(
      `[data-color-control="${activeCampaignColorId}"]`
    );

    if (hidden) hidden.value = draftCampaignColor;

    if (control) {
      const swatch = control.querySelector(".campaign-color-swatch");
      const hexInput = control.querySelector(".campaign-color-hex");
      if (swatch) swatch.style.backgroundColor = draftCampaignColor;
      if (hexInput) hexInput.value = draftCampaignColor;
    }

    closeCampaignColorPicker();
    updateCampaignLivePreview();
  });

  document.getElementById("campaignColorCancel")?.addEventListener(
    "click", closeCampaignColorPicker
  );
  document.getElementById("campaignColorClose")?.addEventListener(
    "click", closeCampaignColorPicker
  );
}


function updateCampaignLivePreview() {
    const title = document.getElementById("campaignTitle");
    const description = document.getElementById("campaignDescription");
    const headingFont = document.getElementById("campaignHeadingFont");
    const bodyFont = document.getElementById("campaignBodyFont");
    const headingSize = document.getElementById("campaignHeadingSize");
    const bodySize = document.getElementById("campaignBodySize");
    const headingWeight = document.getElementById("campaignHeadingWeight");
    const alignment = document.getElementById("campaignTextAlignment");
    const lineSpacing = document.getElementById("campaignLineSpacing");
    const accent = document.getElementById("campaignAccentColor");
    const background = document.getElementById("campaignBgColor");
    const textColor = document.getElementById("campaignTextColor");
    const preview = document.getElementById("campaignLivePreview");

    if (!preview) return;

    const previewTitle = document.getElementById("campaignPreviewTitle");
    const previewText = document.getElementById("campaignPreviewText");

    if (previewTitle) {
        previewTitle.textContent = title.value.trim() || "Your campaign title";
        previewTitle.style.fontFamily = '"' + headingFont.value + '", sans-serif';
        previewTitle.style.fontSize = ({
            small: "18px",
            medium: "22px",
            large: "28px",
            "extra-large": "34px"
        })[headingSize.value] || "22px";
        previewTitle.style.fontWeight = headingWeight.value;
        previewTitle.style.textAlign = alignment.value;
    }

    if (previewText) {
        previewText.textContent = description.value.trim() ||
            "Your campaign description will appear here.";
        previewText.style.fontFamily = '"' + bodyFont.value + '", sans-serif';
        previewText.style.fontSize = ({
            compact: "12px",
            normal: "14px",
            comfortable: "16px"
        })[bodySize.value] || "14px";
        previewText.style.lineHeight = ({
            compact: "1.25",
            normal: "1.5",
            relaxed: "1.8"
        })[lineSpacing.value] || "1.5";
        previewText.style.textAlign = alignment.value;
    }

    preview.style.fontFamily = '"' + bodyFont.value + '", sans-serif';
    preview.style.backgroundColor = background.value;
    preview.style.color = textColor.value;
    preview.style.textAlign = alignment.value;

    const button = document.getElementById("campaignPreviewButton");
    if (button) button.style.backgroundColor = accent.value;
}

[
    "campaignTitle",
    "campaignDescription",
    "campaignHeadingFont",
    "campaignBodyFont",
    "campaignHeadingSize",
    "campaignBodySize",
    "campaignHeadingWeight",
    "campaignTextAlignment",
    "campaignLineSpacing",
    "campaignAccentColor",
    "campaignBgColor",
    "campaignTextColor"
].forEach(id => {
    const field = document.getElementById(id);
    if (field) {
        field.addEventListener("input", updateCampaignLivePreview);
        field.addEventListener("change", updateCampaignLivePreview);
    }
});

updateCampaignLivePreview();

addCurrencies();
updateBudgetEstimate();
handlePayPalReturn().then(() => {
  loadCampaigns();
  loadCampaignPerformance();
 loadCampaignPerformanceDetails();
});
