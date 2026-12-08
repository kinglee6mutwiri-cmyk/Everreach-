import { CURRENCIES } from "./currency-registry.js";

const form = document.getElementById("campaignForm");
const currencySelect = document.getElementById("campaignCurrency");
const campaignList = document.getElementById("campaignList");
const campaignMessage = document.getElementById("campaignMessage");
const refreshButton = document.getElementById("refreshCampaigns");
let editingCampaignId = null;

const campaignFormModal = document.getElementById("campaignFormModal");

function openCampaignFormModal() {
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

document.getElementById("campaignEstimatedTotal").textContent =
formatAmount(total);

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

    card.append(heading, status, reward);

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
    endsAt: document.getElementById("campaignEndsAt").value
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
    endsAt: document.getElementById("campaignEndsAt").value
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
  currencySelect.value = "USD";
  updateBudgetEstimate();
  displayVerifiedUsd(null);
  clearMessage();
  openCampaignFormModal();
});

document.getElementById("createAnotherCampaignButton").addEventListener("click", () => {
  editingCampaignId = null;
  form.reset();
  currencySelect.value = "USD";
  updateBudgetEstimate();
  displayVerifiedUsd(null);
  clearMessage();
  openCampaignFormModal();
});

refreshButton.addEventListener("click", loadCampaigns);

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

addCurrencies();
updateBudgetEstimate();
handlePayPalReturn().then(loadCampaigns);
