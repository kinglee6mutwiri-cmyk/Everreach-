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
    for (const currency of CURRENCIES) {
        const option = document.createElement("option");
        option.value = currency.code;
        option.textContent = `${currency.code} - ${currency.name}`;
        currencySelect.appendChild(option);
    }

    currencySelect.value = "USD";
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
        renderCampaigns(result.campaigns || []);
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

        showMessage(result.message || "Campaign draft saved successfully.");
        await loadCampaigns();
    } catch (error) {
        showMessage(error.message || "Could not save campaign draft.", true);
    } finally {
        submitButton.disabled = false;
        submitButton.textContent = "Save Campaign Draft";
    }
});

refreshButton.addEventListener("click", loadCampaigns);

addCurrencies();
loadCampaigns();
