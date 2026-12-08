import "./style.css";
import SEED_AGENTS from "./assets/agents-seed.json";

const ROSTER_SERVICE =
  import.meta.env.VITE_ROSTER_SERVICE_URL || "http://localhost:8080";
const ANALYTICS_SERVICE =
  import.meta.env.VITE_ANALYTICS_SERVICE_URL || "http://localhost:8081";
const MODE_NAME = import.meta.env.VITE_MODE_NAME || "Development";

function getStorageItem(key) {
  try {
    return typeof window !== "undefined" &&
      window.localStorage &&
      typeof window.localStorage.getItem === "function"
      ? window.localStorage.getItem(key)
      : null;
  } catch {
    return null;
  }
}

function setStorageItem(key, value) {
  try {
    if (
      typeof window !== "undefined" &&
      window.localStorage &&
      typeof window.localStorage.setItem === "function"
    ) {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage errors in restricted or test environments
  }
}

let CURRENT_USER_ID = getStorageItem("user_id") || "p-001";

// Resolves a HAL link href to an absolute URL.
export function resolveHalUrl(href) {
  return /^https?:\/\//i.test(href) ? href : `${ROSTER_SERVICE}${href}`;
}

const CLOUD_TIMEOUT_MS = 30000;
const WAKING_HINT_DELAY_MS = 1500;

export async function apiFetch(url, options = {}) {
  const envBadge = document.getElementById("env-mode-badge");
  const prevBadgeText = envBadge ? envBadge.innerText : null;
  const wakingTimer = setTimeout(() => {
    if (envBadge) envBadge.innerText = "WAKING UP CLOUD SERVICES...";
  }, WAKING_HINT_DELAY_MS);
  try {
    const signal =
      options.signal ||
      (typeof AbortSignal !== "undefined" && AbortSignal.timeout
        ? AbortSignal.timeout(CLOUD_TIMEOUT_MS)
        : undefined);
    return await fetch(url, signal ? { ...options, signal } : options);
  } finally {
    clearTimeout(wakingTimer);
    if (envBadge && prevBadgeText !== null) {
      envBadge.innerText = prevBadgeText;
    }
  }
}

export function prewarmCloudServices() {
  if (ROSTER_SERVICE && ROSTER_SERVICE !== "mock") {
    fetch(`${ROSTER_SERVICE}/api/v1/health`).catch(() => {});
  }
  if (ANALYTICS_SERVICE && ANALYTICS_SERVICE !== "mock") {
    fetch(`${ANALYTICS_SERVICE}/api/v1/health`).catch(() => {});
  }
}

function mockServerLinks(roster) {
  const id = roster.id;
  const links = { self: { href: `/api/v1/rosters/${id}`, method: "GET" } };
  const members = roster.members || [];
  const isCaptain = roster.captainId === CURRENT_USER_ID;

  if (roster.status === "DRAFT") {
    links.add_agent = { href: `/api/v1/rosters/${id}/agents`, method: "POST" };
    if (isCaptain) {
      links.transfer_captain = {
        href: `/api/v1/rosters/${id}/captain`,
        method: "PUT",
      };
      if (members.length >= 5) {
        links.lock_in = { href: `/api/v1/rosters/${id}/lock`, method: "POST" };
      }
    }
    for (const m of members) {
      links[`remove_agent_${m.agentKey}`] = {
        href: `/api/v1/rosters/${id}/agents/${m.agentKey}`,
        method: "DELETE",
      };
    }
  } else if (roster.status === "LOCKED") {
    if (isCaptain) {
      links.unlock = { href: `/api/v1/rosters/${id}/unlock`, method: "POST" };
    }
    links.submit_match = {
      href: `${ANALYTICS_SERVICE}/api/v1/matches/submit`,
      method: "POST",
    };
  } else if (roster.status === "ARCHIVED") {
    links.unarchive = {
      href: `/api/v1/rosters/${id}/unarchive`,
      method: "POST",
    };
  }
  return links;
}

const MAPS = [
  {
    name: "Ascent",
    splash:
      "https://media.valorant-api.com/maps/7ae2338e-4174-0ec1-a713-72ba63a65e38/splash.png",
  },
  {
    name: "Bind",
    splash:
      "https://media.valorant-api.com/maps/2c009f69-416f-43fc-a73a-4500c5c86dcd/splash.png",
  },
  {
    name: "Haven",
    splash:
      "https://media.valorant-api.com/maps/2ee07238-411b-1794-60c3-66a44fe3e86f/splash.png",
  },
];

let availableAgents = [];
let currentRoster = null;

if (typeof document !== "undefined" && document.getElementById("user-select")) {
  document.getElementById("user-select").value = CURRENT_USER_ID;
  document.getElementById("login-btn").onclick = async () => {
    const select = document.getElementById("user-select");
    const selectedUser = select.value;
    const selectedTag = select.selectedOptions[0].dataset.playerTag;
    try {
      const res = await apiFetch(`${ROSTER_SERVICE}/api/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ playerTag: selectedTag, pin: "1234" }),
      });
      if (res.ok) {
        const data = await res.json();
        setStorageItem("jwt_token", data.accessToken);
      }
    } catch (e) {
      setStorageItem("jwt_token", `mock-jwt-token-for-${selectedTag}`);
    }
    CURRENT_USER_ID = selectedUser;
    setStorageItem("user_id", selectedUser);
    loadRoster();
  };
}

async function fetchRiotCatalog() {
  const statusEl = document.getElementById("catalog-status");

  const cached = getStorageItem("cached_agents_catalog");
  if (cached) {
    try {
      availableAgents = JSON.parse(cached);
    } catch {
      availableAgents = SEED_AGENTS;
    }
  } else {
    availableAgents = SEED_AGENTS;
  }
  renderAgentCatalog();

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);

    const res = await fetch(
      "https://valorant-api.com/v1/agents?isPlayableCharacter=true",
      {
        signal: controller.signal,
      },
    );
    clearTimeout(timeout);

    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const liveAgents = (data.data || []).map((a) => ({
      uuid: a.uuid,
      displayName: a.displayName,
      role: a.role ? a.role.displayName : "Duelist",
      displayIcon: a.displayIcon,
      fullPortrait: a.fullPortrait,
    }));

    if (liveAgents.length > 0) {
      availableAgents = liveAgents;
      setStorageItem("cached_agents_catalog", JSON.stringify(availableAgents));
      if (statusEl) statusEl.innerText = "Riot API Online (Full Roster)";
      renderAgentCatalog();
    }
  } catch (e) {
    if (statusEl) {
      statusEl.innerText = cached
        ? "Riot API Offline (Local Cache Active)"
        : "Riot API Offline (Meta Seed Active)";
    }
  }
}

export async function loadRoster(rosterId = currentRoster?.id || "r-101") {
  const envBadge = document.getElementById("env-mode-badge");
  if (envBadge) envBadge.innerText = `Mode: ${MODE_NAME}`;
  CURRENT_USER_ID = getStorageItem("user_id") || CURRENT_USER_ID || "p-001";
  const storedToken = getStorageItem("jwt_token");
  const token = storedToken || "mock-jwt-token";

  if (ROSTER_SERVICE === "mock") {
    if (!currentRoster) {
      currentRoster = {
        id: rosterId,
        captainId: "p-001",
        mapName: "Ascent",
        status: "DRAFT",
        members: [],
      };
    }
    currentRoster._links = mockServerLinks(currentRoster);
    renderRosterUI(currentRoster);
    return;
  }

  if (!storedToken) {
    currentRoster = null;
    renderRosterUI(currentRoster, "unauthenticated");
    return;
  }

  try {
    const res = await apiFetch(`${ROSTER_SERVICE}/api/v1/rosters/${rosterId}`, {
      headers: {
        "X-Player-Id": CURRENT_USER_ID,
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) {
      throw new Error("Failed to fetch roster: " + (await res.text()));
    }
    currentRoster = await res.json();
    renderRosterUI(currentRoster);
  } catch (e) {
    console.error("Error loading roster:", e);
    currentRoster = null;
    renderRosterUI(currentRoster, "error");
  }
}

function clearRosterFeedback() {
  const feedbackBox = document.getElementById("roster-feedback");
  if (feedbackBox) feedbackBox.innerHTML = "";
}

function renderRosterFeedback(title, message, tone = "error") {
  const styles =
    tone === "conflict"
      ? "bg-amber-950/80 border-amber-500/60 text-amber-300"
      : "bg-red-950/80 border-red-500/60 text-red-300";

  const html = `
        <div data-roster-error="true" class="p-3 border rounded clip-card ${styles}">
            <span class="font-teko text-lg uppercase tracking-wider block leading-none">${title}</span>
            <div class="text-xs font-mono text-gray-200 mt-1">${message}</div>
        </div>
    `;

  const feedbackBox = document.getElementById("roster-feedback");
  if (feedbackBox) {
    feedbackBox.innerHTML = html;
    return;
  }

  const resultCard = document.getElementById("match-result-card");
  if (resultCard) {
    resultCard.innerHTML = html;
  }
}

function extractApiErrorMessage(rawBody, status) {
  let parsed = null;
  try {
    parsed = rawBody ? JSON.parse(rawBody) : null;
  } catch {
    parsed = null;
  }
  const detail =
    parsed?._embedded?.errors?.[0]?.message ||
    parsed?.message ||
    (rawBody && rawBody.trim()) ||
    "Request rejected by Roster Service";
  const codePrefix = parsed?.code ? `[${parsed.code}] ` : "";
  return `${codePrefix}${detail} (HTTP ${status})`;
}

export function renderRosterUI(roster, reason = "unknown") {
  clearRosterFeedback();

  if (!roster) {
    const authBox = document.getElementById("auth-box");
    if (reason === "unauthenticated") {
      if (authBox)
        authBox.classList.add(
          "ring-2",
          "ring-valored",
          "shadow-neon",
          "animate-pulse",
        );
      document.getElementById("roster-header").innerHTML = `
                <div class="p-6 text-center bg-amber-950/40 border border-amber-500/40 rounded-lg">
                    <div class="text-4xl mb-2">🔐</div>
                    <h2 class="font-teko text-3xl text-white uppercase tracking-wider leading-none">Not Logged In</h2>
                    <p class="text-amber-200 text-xs font-mono mt-2">
                        Pick your player and click <strong>JWT Login</strong> above to continue.
                    </p>
                    <button id="goto-login-btn" type="button"
                            class="mt-4 bg-valored hover:bg-red-600 text-white font-teko text-base tracking-wider px-4 py-1.5 clip-button uppercase">
                        Focus Login
                    </button>
                </div>
            `;
      const btn = document.getElementById("goto-login-btn");
      if (btn)
        btn.onclick = () => document.getElementById("user-select")?.focus();
    } else {
      if (authBox)
        authBox.classList.remove(
          "ring-2",
          "ring-valored",
          "shadow-neon",
          "animate-pulse",
        );
      document.getElementById("roster-header").innerHTML = "";
    }
    const grid = document.getElementById("agents-grid");
    grid.innerHTML =
      '<div class="p-4 text-center text-gray-500">Roster not available</div>';
    document.getElementById("hateoas-actions").innerHTML = "";
    return;
  }

  const authBox = document.getElementById("auth-box");
  if (authBox)
    authBox.classList.remove(
      "ring-2",
      "ring-valored",
      "shadow-neon",
      "animate-pulse",
    );
  const currentMap =
    MAPS.find((m) => m.name.toLowerCase() === roster.mapName.toLowerCase()) ||
    MAPS[0];

  document.getElementById("roster-header").innerHTML = `
        <div class="relative overflow-hidden rounded-lg border border-gray-700/60 p-5 bg-cover bg-center shadow-2xl transition-all"
             style="background-image: linear-gradient(to right, rgba(15,25,35,0.95), rgba(15,25,35,0.65)), url('${currentMap.splash}');">
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                    <span class="text-[10px] font-mono text-valored tracking-widest uppercase block mb-1">Selected Tactical Map</span>
                    <h2 class="font-teko text-4xl text-white uppercase leading-none font-bold">${roster.mapName}</h2>
                </div>
                <div class="flex items-center space-x-2">
                    <span class="px-3 py-1 font-mono text-xs font-bold rounded uppercase clip-corner ${
                      roster.status === "LOCKED"
                        ? "bg-red-950 text-red-300 border border-red-500/60 shadow-neon"
                        : roster.status === "ARCHIVED"
                          ? "bg-gray-900 text-gray-400 border border-gray-700"
                          : "bg-amber-950 text-amber-300 border border-amber-500/60"
                    }">${roster.status} PHASE</span>
                </div>
            </div>
        </div>
    `;

  const grid = document.getElementById("agents-grid");
  grid.innerHTML = "";

  const members = Array.isArray(roster.members) ? roster.members : [];
  // Pure View / HATEOAS: client relies exclusively on _links.transfer_captain from server
  const transferCaptainLink = roster._links && roster._links.transfer_captain;
  const canTransferCaptain = transferCaptainLink !== undefined;

  for (let i = 0; i < 5; i++) {
    const slot = i + 1;
    const member = members.find((m) => m.slot === slot);

    if (member) {
      const agentIcon =
        availableAgents.find(
          (a) => a.displayName.toLowerCase() === member.agentKey.toLowerCase(),
        )?.fullPortrait || "/agent-placeholder.svg";

      const removeLink =
        roster._links && roster._links[`remove_agent_${member.agentKey}`];
      const hasRemovePermission = removeLink !== undefined;
      const isMemberCaptain =
        member.roleType === "CAPTAIN" || member.playerId === roster.captainId;
      const showTransferBtn = canTransferCaptain && !isMemberCaptain;

      grid.innerHTML += `
                <div class="bg-valodark/90 border border-gray-700/80 rounded-lg p-3 flex items-center space-x-3 clip-card">
                    <img src="${agentIcon}"
                         class="w-14 h-14 rounded object-cover bg-gray-950 border border-gray-800">
                    <div class="flex-1 min-w-0">
                        <div class="flex items-center space-x-1.5">
                            <span class="text-[10px] font-mono text-gray-500">#${member.slot}</span>
                            <h4 class="font-teko text-xl text-white truncate uppercase leading-none">${member.agentKey}</h4>
                            ${isMemberCaptain ? '<span class="text-[9px] font-mono bg-valored text-white px-1.5 py-0.5 rounded font-black clip-tag">CAPTAIN</span>' : ""}
                        </div>
                        <span class="text-[10px] font-mono text-gray-400 uppercase tracking-widest block">${member.playerTag || member.playerId}</span>
                    </div>
                    <div class="flex items-center space-x-1.5">
                        ${
                          showTransferBtn
                            ? `
                        <button type="button"
                                data-transfer-captain="${member.playerId}"
                                onclick="transferCaptain('${member.playerId}')"
                                title="Transfer captain rights to ${member.playerTag || member.playerId}"
                                class="text-[10px] font-mono uppercase tracking-wider px-2 py-1 rounded border border-amber-500/60 text-amber-300 hover:bg-amber-950/70 hover:text-amber-200 transition">
                            Make Captain
                        </button>
                        `
                            : ""
                        }
                        ${
                          hasRemovePermission
                            ? `
                        <button type="button" onclick="removeAgent('${member.agentKey}')" class="text-gray-400 hover:text-red-500 hover:bg-red-900/20 p-1 rounded transition">
                            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                                <path d="M18 6l-12 12"></path>
                                <path d="M6 6l12 12"></path>
                            </svg>
                        </button>
                        `
                            : ""
                        }
                    </div>
                </div>
            `;
    } else {
      grid.innerHTML += `
                <div class="border-2 border-dashed border-gray-800 rounded-lg p-3 flex items-center justify-center space-x-2 text-gray-600 font-mono text-xs clip-card min-h-[72px]">
                    <span>+ SLOT #${slot} EMPTY</span>
                </div>
            `;
    }
  }

  const actionsBox = document.getElementById("hateoas-actions");
  actionsBox.innerHTML = "";

  if (roster._links && roster._links.lock_in) {
    const btn = document.createElement("button");
    btn.id = "lock-btn";
    btn.className =
      "bg-valored hover:bg-red-600 text-white font-teko text-lg tracking-wider px-4 py-1.5 clip-button shadow-neon uppercase";
    btn.textContent = "LOCK IN ROSTER";
    btn.onclick = () => executeHalAction(roster._links.lock_in);
    actionsBox.appendChild(btn);
  }

  if (roster._links && roster._links.unlock) {
    const btn = document.createElement("button");
    btn.className =
      "bg-amber-600 hover:bg-amber-700 text-white font-teko text-lg tracking-wider px-4 py-1.5 clip-button uppercase";
    btn.textContent = "UNLOCK ROSTER";
    btn.onclick = () => executeHalAction(roster._links.unlock);
    actionsBox.appendChild(btn);
  }

  if (roster._links && roster._links.unarchive) {
    const btn = document.createElement("button");
    btn.className =
      "bg-blue-600 hover:bg-blue-700 text-white font-teko text-lg tracking-wider px-4 py-1.5 clip-button uppercase";
    btn.textContent = "UNARCHIVE ROSTER";
    btn.onclick = () => unarchiveRoster();
    actionsBox.appendChild(btn);
  }
}

export async function transferCaptain(newCaptainId) {
  clearRosterFeedback();

  if (!currentRoster) {
    renderRosterFeedback("Captain Transfer Failed", "Roster is not loaded.");
    return false;
  }

  const transferLink =
    currentRoster._links && currentRoster._links.transfer_captain;
  if (!transferLink) {
    renderRosterFeedback(
      "Captain Transfer Unavailable",
      "Action is not permitted in the current roster state (403).",
    );
    return false;
  }

  if (ROSTER_SERVICE === "mock") {
    const target = (currentRoster.members || []).find(
      (m) => m.playerId === newCaptainId,
    );
    if (!target) {
      renderRosterFeedback(
        "Captain Transfer Failed (400)",
        "New captain must be a current member of the roster.",
      );
      return false;
    }
    currentRoster.captainId = newCaptainId;
    currentRoster.members = currentRoster.members.map((m) => ({
      ...m,
      roleType: m.playerId === newCaptainId ? "CAPTAIN" : "PLAYER",
    }));
    currentRoster._links = mockServerLinks(currentRoster);
    renderRosterUI(currentRoster);
    return true;
  }

  CURRENT_USER_ID = getStorageItem("user_id") || CURRENT_USER_ID || "p-001";
  const token = getStorageItem("jwt_token") || "mock-jwt-token";

  try {
    const res = await apiFetch(resolveHalUrl(transferLink.href), {
      method: transferLink.method || "PUT",
      headers: {
        "Content-Type": "application/json",
        "X-Player-Id": CURRENT_USER_ID,
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ newCaptainId }),
    });

    if (!res.ok) {
      const rawBody = await res.text();
      const message = extractApiErrorMessage(rawBody, res.status);
      if (res.status === 403) {
        renderRosterFeedback("Access Denied — Forbidden (403)", message);
      } else if (res.status === 409) {
        renderRosterFeedback("State Conflict (409)", message, "conflict");
      } else {
        renderRosterFeedback(
          `Captain Transfer Failed (${res.status})`,
          message,
        );
      }
      return false;
    }

    // Re-GET updated roster state so _links reflect the new captain role
    await loadRoster(currentRoster.id);
    return true;
  } catch (e) {
    console.error("Transfer captain failed:", e);
    renderRosterFeedback(
      "Captain Transfer Failed",
      e.message || "Network error",
    );
    return false;
  }
}

if (typeof window !== "undefined") {
  window.transferCaptain = transferCaptain;
}

function renderAgentCatalog() {
  const catalogGrid = document.getElementById("catalog-grid");
  if (!catalogGrid) return;

  catalogGrid.innerHTML = availableAgents
    .map(
      (a) => `
        <div onclick="selectAgentFromCatalog('${a.displayName.toLowerCase()}')"
             class="group relative bg-valodark p-2 rounded border border-gray-800 hover:border-valored cursor-pointer transition text-center">
            <img src="${a.displayIcon || "/agent-placeholder.svg"}"
                 onerror="this.onerror=null;this.src='/agent-placeholder.svg';"
                 class="w-10 h-10 mx-auto object-contain group-hover:scale-110 transition">
            <span class="block text-[10px] font-mono uppercase text-gray-400 mt-1 truncate">${a.displayName}</span>
        </div>
    `,
    )
    .join("");
}

window.selectAgentFromCatalog = async (agentKey) => {
  if (!currentRoster) {
    alert("Roster not available. Please try again later.");
    return;
  }
  if (currentRoster.status !== "DRAFT") {
    alert("Roster is LOCKED or ARCHIVED. Cannot modify agents.");
    return;
  }
  if (currentRoster.members.length >= 5) {
    alert("Roster already has 5 agents!");
    return;
  }

  const token = getStorageItem("jwt_token") || "mock-jwt-token";

  const occupiedSlots = new Set(currentRoster.members.map((m) => m.slot));
  let slot = 1;
  while (occupiedSlots.has(slot) && slot <= 5) {
    slot++;
  }

  const playerId = `p-00${slot}`;

  if (ROSTER_SERVICE === "mock") {
    currentRoster.members.push({
      slot,
      playerId,
      playerTag: `Player#00${slot}`,
      agentKey,
      roleType: currentRoster.captainId === playerId ? "CAPTAIN" : "PLAYER",
    });
    currentRoster._links = mockServerLinks(currentRoster);
    renderRosterUI(currentRoster);
    return;
  }

  const addLink = currentRoster._links && currentRoster._links.add_agent;
  if (!addLink) {
    alert("This roster does not allow adding agents right now.");
    return;
  }
  const res = await apiFetch(`${resolveHalUrl(addLink.href)}`, {
    method: addLink.method,
    headers: {
      "Content-Type": "application/json",
      "X-Player-Id": CURRENT_USER_ID,
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ slot, playerId, agentKey }),
  });

  if (!res.ok) {
    const error = await res.json();
    alert("Failed to add agent: " + (error.message || "Unknown error"));
    return;
  }

  loadRoster(currentRoster.id);
};

window.removeAgent = async (agentKey) => {
  if (!currentRoster) {
    alert("Roster not available. Please try again later.");
    return;
  }
  if (currentRoster.status !== "DRAFT") {
    alert("Roster is LOCKED or ARCHIVED. Cannot modify agents.");
    return;
  }

  const token = getStorageItem("jwt_token") || "mock-jwt-token";
  const removeLink = currentRoster._links[`remove_agent_${agentKey}`];

  if (!removeLink) {
    alert("Remove agent link not available.");
    return;
  }

  if (ROSTER_SERVICE === "mock") {
    currentRoster.members = currentRoster.members.filter(
      (m) => m.agentKey !== agentKey,
    );
    currentRoster._links = mockServerLinks(currentRoster);
    renderRosterUI(currentRoster);
    return;
  }

  const res = await apiFetch(resolveHalUrl(removeLink.href), {
    method: removeLink.method,
    headers: {
      "X-Player-Id": CURRENT_USER_ID,
      Authorization: `Bearer ${token}`,
    },
  });

  if (!res.ok) {
    const error = await res.json();
    alert("Failed to remove agent: " + (error.message || "Unknown error"));
    return;
  }

  loadRoster(currentRoster.id);
};

async function executeHalAction(link) {
  const token = getStorageItem("jwt_token") || "mock-jwt-token";

  if (ROSTER_SERVICE === "mock") {
    if (link.href.endsWith("/lock")) currentRoster.status = "LOCKED";
    else if (link.href.endsWith("/unlock")) currentRoster.status = "DRAFT";
    currentRoster._links = mockServerLinks(currentRoster);
    renderRosterUI(currentRoster);
    return;
  }

  try {
    const res = await apiFetch(resolveHalUrl(link.href), {
      method: link.method,
      headers: {
        "X-Player-Id": CURRENT_USER_ID,
        Authorization: `Bearer ${token}`,
      },
    });
    if (res.ok) loadRoster(currentRoster.id);
  } catch (e) {
    alert("Action execution failed");
  }
}

async function unarchiveRoster() {
  const token = getStorageItem("jwt_token") || "mock-jwt-token";

  if (ROSTER_SERVICE === "mock") {
    currentRoster.status = "DRAFT";
    currentRoster._links = mockServerLinks(currentRoster);
    renderRosterUI(currentRoster);
    return;
  }

  const unarchiveLink = currentRoster._links && currentRoster._links.unarchive;
  if (!unarchiveLink) {
    document.getElementById("match-result-card").innerHTML = `
            <div class="p-4 bg-red-950/80 border border-red-500/60 rounded clip-card">
                <span class="font-teko text-xl text-red-300 uppercase">Unarchive Failed</span>
                <div class="text-xs font-mono text-gray-300 mt-1">This roster does not offer an unarchive action.</div>
            </div>
        `;
    return;
  }

  try {
    const res = await apiFetch(resolveHalUrl(unarchiveLink.href), {
      method: unarchiveLink.method,
      headers: {
        "X-Player-Id": CURRENT_USER_ID,
        Authorization: `Bearer ${token}`,
      },
    });
    if (res.ok) {
      loadRoster(currentRoster.id);
    } else {
      const errorBody = await res.text();
      let errorMessage = "Unknown error";
      try {
        const parsed = JSON.parse(errorBody);
        errorMessage =
          parsed?._embedded?.errors?.[0]?.message ||
          parsed?.message ||
          errorBody;
      } catch {
        errorMessage = errorBody || "Unknown error";
      }
      document.getElementById("match-result-card").innerHTML = `
                <div class="p-4 bg-red-950/80 border border-red-500/60 rounded clip-card">
                    <span class="font-teko text-xl text-red-300 uppercase">Unarchive Failed</span>
                    <div class="text-xs font-mono text-gray-300 mt-1">${errorMessage}</div>
                </div>
            `;
    }
  } catch (e) {
    console.error("Unarchive failed:", e);
    document.getElementById("match-result-card").innerHTML = `
            <div class="p-4 bg-red-950/80 border border-red-500/60 rounded clip-card">
                <span class="font-teko text-xl text-red-300 uppercase">Unarchive Failed</span>
                <div class="text-xs font-mono text-gray-300 mt-1">${e.message || "Unknown error"}</div>
            </div>
        `;
  }
}

const matchForm =
  typeof document !== "undefined"
    ? document.getElementById("match-form")
    : null;
if (matchForm) {
  matchForm.onsubmit = async (e) => {
    e.preventDefault();
    const resultCard = document.getElementById("match-result-card");
    if (resultCard) resultCard.innerHTML = "";

    try {
      if (!currentRoster) {
        throw new Error("No active roster to submit a match for.");
      }
      const token = getStorageItem("jwt_token");
      const isWin = document.getElementById("outcome").value === "WIN";
      const stats = {
        roundMargin: parseInt(document.getElementById("margin").value, 10),
        kills: parseInt(document.getElementById("kills").value, 10),
        deaths: parseInt(document.getElementById("deaths").value, 10),
        assists: parseInt(document.getElementById("assists").value, 10),
        combatScore: parseInt(document.getElementById("acs").value, 10),
      };
      if (Object.values(stats).some(Number.isNaN)) {
        throw new Error(
          "Please fill all match stats (margin, kills, deaths, assists, ACS) with numbers.",
        );
      }

      const payload = {
        rosterId: currentRoster.id,
        playerId: CURRENT_USER_ID,
        mapName: currentRoster.mapName,
        isWin,
        ...stats,
        isAfk: false,
      };

      const submitLink =
        currentRoster._links && currentRoster._links.submit_match;
      if (!submitLink) {
        throw new Error("This roster is not open for match submission.");
      }

      if (ROSTER_SERVICE === "mock") {
        const deltaRR = isWin ? 17 : -14;
        currentRoster.status = "ARCHIVED";
        currentRoster._links = mockServerLinks(currentRoster);
        renderMatchResult({
          matchId: `m-${Date.now()}`,
          deltaRR,
          tierStatus: isWin ? "PROMOTED" : "MAINTAINED",
        });
        renderRosterUI(currentRoster);
        return;
      }

      const res = await apiFetch(resolveHalUrl(submitLink.href), {
        method: submitLink.method,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });

      if (res.status === 409) {
        document.getElementById("match-result-card").innerHTML = `
                    <div class="p-4 bg-amber-950/80 border border-amber-500/60 rounded clip-card">
                        <span class="font-teko text-xl text-amber-300 uppercase">Match Already Submitted</span>
                        <div class="text-xs font-mono text-gray-300 mt-1">This roster already has a match recorded. Unarchive to submit again.</div>
                    </div>
                `;
        return;
      }

      const rawBody = await res.text();
      let data = null;
      try {
        data = rawBody ? JSON.parse(rawBody) : null;
      } catch {
        data = null;
      }

      if (!res.ok || !isValidMatchResult(data)) {
        const errorMessage =
          data?._embedded?.errors?.[0]?.message ||
          data?.message ||
          (rawBody && rawBody.trim()) ||
          `Analytics service returned ${res.status || "no response"}`;
        throw new Error(errorMessage);
      }

      renderMatchResult(data);
      loadRoster(currentRoster.id);
    } catch (e) {
      console.error("Match submission failed:", e);
      document.getElementById("match-result-card").innerHTML = `
                <div class="p-4 bg-red-950/80 border border-red-500/60 rounded clip-card">
                    <span class="font-teko text-xl text-red-300 uppercase">Match Submission Failed</span>
                    <div class="text-xs font-mono text-gray-300 mt-1">${e.message || "Unknown error"}</div>
                </div>
            `;
    }
  };
}

export function isValidMatchResult(data) {
  return (
    !!data &&
    Number.isFinite(data.deltaRR) &&
    typeof data.tierStatus === "string"
  );
}

function renderMatchResult(data) {
  document.getElementById("match-result-card").innerHTML = `
        <div class="p-4 bg-emerald-950/80 border border-emerald-500/60 rounded clip-card">
            <div class="flex justify-between items-center">
                <span class="font-teko text-xl text-emerald-300 uppercase">Match Calculation Result</span>
                <span class="font-mono font-bold text-lg text-emerald-400">${data.deltaRR >= 0 ? "+" : ""}${data.deltaRR} RR</span>
            </div>
            <div class="text-xs font-mono text-gray-300 mt-1">Tier Status: <strong class="text-white">${data.tierStatus}</strong></div>
        </div>
    `;
}

if (typeof window !== "undefined") {
  document.addEventListener("DOMContentLoaded", () => {
    prewarmCloudServices();
    fetchRiotCatalog();
    loadRoster();
  });
}
