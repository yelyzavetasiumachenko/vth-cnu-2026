import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  renderRosterUI,
  isValidMatchResult,
  resolveHalUrl,
  loadRoster,
  transferCaptain,
} from "./main.js";

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}

describe("HATEOAS UI Contract Tests (ua.cdu.edu.fotius.fspm.valorant)", () => {
  beforeEach(() => {
    Object.defineProperty(window, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
    });
    document.body.innerHTML = `
            <div id="env-mode-badge"></div>
            <div id="auth-box"></div>
            <div id="user-select"></div>
            <div id="roster-header"></div>
            <div id="roster-feedback"></div>
            <div id="agents-grid"></div>
            <div id="hateoas-actions"></div>
            <div id="match-result-card"></div>
        `;
  });

  it("GIVEN Roster response WITH _links.lock_in THEN renders Lock In button in DOM", () => {
    const mockRoster = {
      id: "r-101",
      mapName: "Ascent",
      status: "DRAFT",
      members: [],
      _links: {
        lock_in: { href: "/api/v1/rosters/r-101/lock", method: "POST" },
      },
    };
    renderRosterUI(mockRoster);
    const lockBtn = document.getElementById("lock-btn");
    expect(lockBtn).not.toBeNull();
    expect(lockBtn.textContent).toBe("LOCK IN ROSTER");
  });

  it("GIVEN null roster with reason 'unauthenticated' THEN shows Not Logged In prompt and pulses auth-box", () => {
    renderRosterUI(null, "unauthenticated");
    const header = document.getElementById("roster-header");
    expect(header.textContent).toMatch(/Not Logged In/i);
    const gotoBtn = document.getElementById("goto-login-btn");
    expect(gotoBtn).not.toBeNull();
    expect(document.getElementById("auth-box").className).toMatch(
      /animate-pulse/,
    );
  });

  it("GIVEN null roster with reason 'error' THEN clears any pulse and shows no login prompt", () => {
    renderRosterUI(null, "error");
    const header = document.getElementById("roster-header");
    expect(header.innerHTML).toBe("");
    expect(document.getElementById("auth-box").className).not.toMatch(
      /animate-pulse/,
    );
  });

  it("GIVEN authenticated roster THEN clears auth-box pulse left over from a prior prompt", () => {
    renderRosterUI(null, "unauthenticated");
    expect(document.getElementById("auth-box").className).toMatch(
      /animate-pulse/,
    );
    const mockRoster = {
      id: "r-101",
      mapName: "Ascent",
      status: "DRAFT",
      members: [],
      _links: {},
    };
    renderRosterUI(mockRoster);
    expect(document.getElementById("auth-box").className).not.toMatch(
      /animate-pulse/,
    );
  });

  it("GIVEN ARCHIVED roster THEN renders UNARCHIVE ROSTER button", () => {
    const mockRoster = {
      id: "r-101",
      mapName: "Ascent",
      status: "ARCHIVED",
      members: [],
      _links: {
        unarchive: { href: "/api/v1/rosters/r-101/unarchive", method: "POST" },
      },
    };
    renderRosterUI(mockRoster);
    const unarchiveBtn = Array.from(document.querySelectorAll("button")).find(
      (b) => b.textContent === "UNARCHIVE ROSTER",
    );
    expect(unarchiveBtn).not.toBeNull();
    expect(unarchiveBtn.className).toContain("bg-blue-600");
  });

  it("GIVEN DRAFT roster THEN does NOT render UNARCHIVE ROSTER button", () => {
    const mockRoster = {
      id: "r-101",
      mapName: "Ascent",
      status: "DRAFT",
      members: [],
      _links: {},
    };
    renderRosterUI(mockRoster);
    const unarchiveBtn = Array.from(document.querySelectorAll("button")).find(
      (b) => b.textContent === "UNARCHIVE ROSTER",
    );
    expect(unarchiveBtn).toBeUndefined();
  });

  it("GIVEN empty DRAFT roster (members: []) THEN renders 5 EMPTY slot placeholders", () => {
    const mockRoster = {
      id: "r-101",
      mapName: "Ascent",
      status: "DRAFT",
      members: [],
      _links: { self: { href: "/api/v1/rosters/r-101", method: "GET" } },
    };
    renderRosterUI(mockRoster);
    const grid = document.getElementById("agents-grid");
    expect(grid.innerHTML).toContain("SLOT #1 EMPTY");
    expect(grid.innerHTML).toContain("SLOT #5 EMPTY");
  });

  it("GIVEN roster response with MISSING members field (malformed) THEN does not crash and renders empty slots", () => {
    const malformedRoster = {
      id: "r-101",
      mapName: "Ascent",
      status: "DRAFT",
      _links: { self: { href: "/api/v1/rosters/r-101", method: "GET" } },
    };
    expect(() => renderRosterUI(malformedRoster)).not.toThrow();
    expect(document.getElementById("agents-grid").innerHTML).toContain(
      "SLOT #1 EMPTY",
    );
  });
});

describe("Transfer Captaincy (HATEOAS Pure View, Re-GET & Error Handling)", () => {
  const initialDraftRoster = {
    id: "r-101",
    captainId: "p-001",
    mapName: "Ascent",
    status: "DRAFT",
    members: [
      {
        slot: 1,
        playerId: "p-001",
        playerTag: "ProGamer#EUW",
        agentKey: "jett",
        roleType: "CAPTAIN",
      },
      {
        slot: 2,
        playerId: "p-002",
        playerTag: "Tactician#UA",
        agentKey: "omen",
        roleType: "PLAYER",
      },
      {
        slot: 3,
        playerId: "p-003",
        playerTag: "DuelistKing#NA",
        agentKey: "sova",
        roleType: "PLAYER",
      },
    ],
    _links: {
      self: { href: "/api/v1/rosters/r-101", method: "GET" },
      transfer_captain: {
        href: "/api/v1/rosters/r-101/captain",
        method: "PUT",
      },
      lock_in: { href: "/api/v1/rosters/r-101/lock", method: "POST" },
    },
  };

  beforeEach(() => {
    Object.defineProperty(window, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
    });
    window.localStorage.setItem("jwt_token", "jwt-token-for-ProGamer#EUW");
    window.localStorage.setItem("user_id", "p-001");

    document.body.innerHTML = `
            <div id="env-mode-badge"></div>
            <div id="auth-box"></div>
            <div id="user-select"></div>
            <div id="roster-header"></div>
            <div id="roster-feedback"></div>
            <div id="agents-grid"></div>
            <div id="hateoas-actions"></div>
            <div id="match-result-card"></div>
        `;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("GIVEN DRAFT roster WITH _links.transfer_captain THEN renders Make Captain buttons only for non-captain players", () => {
    renderRosterUI(initialDraftRoster);
    const transferButtons = document.querySelectorAll(
      "[data-transfer-captain]",
    );
    expect(transferButtons.length).toBe(2);
    expect(transferButtons[0].getAttribute("data-transfer-captain")).toBe(
      "p-002",
    );
    expect(transferButtons[1].getAttribute("data-transfer-captain")).toBe(
      "p-003",
    );
    expect(
      document.querySelector('[data-transfer-captain="p-001"]'),
    ).toBeNull();
  });

  it("GIVEN roster WITHOUT _links.transfer_captain (Pure View) THEN renders NO Make Captain buttons", () => {
    const rosterWithoutTransferLink = {
      ...initialDraftRoster,
      _links: {
        self: { href: "/api/v1/rosters/r-101", method: "GET" },
      },
    };
    renderRosterUI(rosterWithoutTransferLink);
    expect(document.querySelectorAll("[data-transfer-captain]").length).toBe(0);
  });

  it("GIVEN 200 OK from PUT /rosters/{id}/captain THEN executes Re-GET and updates UI & HATEOAS links", async () => {
    const updatedRosterAfterTransfer = {
      ...initialDraftRoster,
      captainId: "p-002",
      members: [
        {
          slot: 1,
          playerId: "p-001",
          playerTag: "ProGamer#EUW",
          agentKey: "jett",
          roleType: "PLAYER",
        },
        {
          slot: 2,
          playerId: "p-002",
          playerTag: "Tactician#UA",
          agentKey: "omen",
          roleType: "CAPTAIN",
        },
        {
          slot: 3,
          playerId: "p-003",
          playerTag: "DuelistKing#NA",
          agentKey: "sova",
          roleType: "PLAYER",
        },
      ],
      // Server no longer exposes transfer_captain or lock_in to p-001 after transfer
      _links: {
        self: { href: "/api/v1/rosters/r-101", method: "GET" },
      },
    };

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      // 1. Initial loadRoster()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(initialDraftRoster), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      // 2. PUT /api/v1/rosters/r-101/captain
      .mockResolvedValueOnce(new Response("", { status: 200 }))
      // 3. Re-GET /api/v1/rosters/r-101
      .mockResolvedValueOnce(
        new Response(JSON.stringify(updatedRosterAfterTransfer), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

    await loadRoster("r-101");
    expect(document.querySelectorAll("[data-transfer-captain]").length).toBe(2);

    const ok = await transferCaptain("p-002");
    expect(ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    const [putUrl, putInit] = fetchMock.mock.calls[1];
    expect(putUrl).toContain("/api/v1/rosters/r-101/captain");
    expect(putInit.method).toBe("PUT");
    expect(putInit.headers["X-Player-Id"]).toBe("p-001");
    expect(JSON.parse(putInit.body)).toEqual({ newCaptainId: "p-002" });

    const [reGetUrl] = fetchMock.mock.calls[2];
    expect(reGetUrl).toContain("/api/v1/rosters/r-101");

    // UI reflects updated HATEOAS links (no transfer buttons or lock_in for ex-captain)
    expect(document.querySelectorAll("[data-transfer-captain]").length).toBe(0);
    expect(document.getElementById("lock-btn")).toBeNull();
    expect(document.getElementById("agents-grid").innerHTML).toContain(
      "Tactician#UA",
    );
  });

  it("GIVEN API returns 400 Bad Request THEN shows 400 error feedback and does NOT trigger Re-GET", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify(initialDraftRoster), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: "SELF_CAPTAIN_TRANSFER",
            message: "newCaptainId must differ from the current captain ID",
          }),
          { status: 400 },
        ),
      );

    await loadRoster("r-101");
    const ok = await transferCaptain("p-002");

    expect(ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2); // Initial GET + PUT only (no Re-GET)
    const feedback = document.getElementById("roster-feedback").textContent;
    expect(feedback).toContain("400");
    expect(feedback).toContain("SELF_CAPTAIN_TRANSFER");
  });

  it("GIVEN API returns 403 Forbidden THEN shows 403 error feedback and does NOT trigger Re-GET", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify(initialDraftRoster), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: "FORBIDDEN_NOT_CAPTAIN",
            message: "Only roster captain (p-001) can perform this action",
          }),
          { status: 403 },
        ),
      );

    await loadRoster("r-101");
    const ok = await transferCaptain("p-002");

    expect(ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const feedback = document.getElementById("roster-feedback").textContent;
    expect(feedback).toContain("403");
    expect(feedback).toContain("FORBIDDEN_NOT_CAPTAIN");
  });

  it("GIVEN API returns 409 Conflict THEN shows 409 conflict feedback and does NOT trigger Re-GET", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify(initialDraftRoster), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: "ROSTER_NOT_IN_DRAFT",
            message: "Cannot transfer captain when roster status is LOCKED",
          }),
          { status: 409 },
        ),
      );

    await loadRoster("r-101");
    const ok = await transferCaptain("p-002");

    expect(ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const feedback = document.getElementById("roster-feedback").textContent;
    expect(feedback).toContain("409");
    expect(feedback).toContain("ROSTER_NOT_IN_DRAFT");
  });
});

describe("Match submission result validation (no false success card)", () => {
  it("GIVEN a well-formed result THEN it is valid", () => {
    expect(
      isValidMatchResult({
        matchId: "m-1",
        deltaRR: 17,
        tierStatus: "MAINTAINED",
      }),
    ).toBe(true);
  });

  it("GIVEN negative deltaRR THEN still valid", () => {
    expect(isValidMatchResult({ deltaRR: -12, tierStatus: "DEMOTE" })).toBe(
      true,
    );
  });

  it("GIVEN error body (no deltaRR/tierStatus) THEN invalid -> must NOT render green", () => {
    const errorBody = {
      _embedded: { errors: [{ message: "Roster must be LOCKED" }] },
    };
    expect(isValidMatchResult(errorBody)).toBe(false);
  });

  it("GIVEN deltaRR missing or non-numeric THEN invalid", () => {
    expect(isValidMatchResult({ tierStatus: "MAINTAINED" })).toBe(false);
    expect(
      isValidMatchResult({ deltaRR: "not-a-number", tierStatus: "MAINTAINED" }),
    ).toBe(false);
    expect(isValidMatchResult({ deltaRR: NaN, tierStatus: "MAINTAINED" })).toBe(
      false,
    );
  });

  it("GIVEN null/undefined body THEN invalid", () => {
    expect(isValidMatchResult(null)).toBe(false);
    expect(isValidMatchResult(undefined)).toBe(false);
    expect(isValidMatchResult({})).toBe(false);
  });
});

describe("resolveHalUrl (follow links, never rebuild routes)", () => {
  it("GIVEN an absolute cross-service href THEN used verbatim (frontend need not know the host)", () => {
    expect(
      resolveHalUrl("http://analytics.internal/api/v1/matches/submit"),
    ).toBe("http://analytics.internal/api/v1/matches/submit");
    expect(resolveHalUrl("https://svc.gcp.example/submit")).toBe(
      "https://svc.gcp.example/submit",
    );
  });

  it("GIVEN a service-relative href THEN prefixed with the roster service base", () => {
    const out = resolveHalUrl("/api/v1/rosters/r-101/lock");
    expect(out.endsWith("/api/v1/rosters/r-101/lock")).toBe(true);
    expect(out).not.toBe("/api/v1/rosters/r-101/lock");
  });
});
