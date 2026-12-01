import { describe, expect, jest, test } from "bun:test";

import { api, clearReleaseConstantCache, getActiveAuthToken, requestFailedMessage, setActiveAuthToken, validationErrorMessage, withQuery } from "./api";
import { emptySession } from "./session-store";
import type { AuthUser } from "./types";

class MemoryStorage {
  private map = new Map<string, string>();
  getItem = (key: string) => this.map.get(key) ?? null;
  setItem = (key: string, value: string) => void this.map.set(key, String(value));
  removeItem = (key: string) => void this.map.delete(key);
  clear = () => this.map.clear();
}

if (typeof globalThis.localStorage === "undefined") {
  (globalThis as { localStorage?: unknown }).localStorage = new MemoryStorage();
}
if (typeof globalThis.window === "undefined") {
  (globalThis as unknown as { window: EventTarget }).window = globalThis;
}

function authUser(username: string): AuthUser {
  return { username, name: username, role: "student" };
}

test("report generation sends the observed report revision without rounding it", async () => {
  const originalFetch = globalThis.fetch;
  const bodies: unknown[] = [];
  globalThis.fetch = (async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    await api.classroom.generateReport(null);
    await api.classroom.generateReport("2026-09-23T00:01:02.123456+00:00");
    expect(bodies).toEqual([
      { expected_report_updated_at: null },
      { expected_report_updated_at: "2026-09-23T00:01:02.123456+00:00" },
    ]);
  } finally { globalThis.fetch = originalFetch; }
});

test("session saves send the full snapshot and exact base revision as a PUT", async () => {
  const originalFetch = globalThis.fetch;
  const calls: { url: string; init?: RequestInit }[] = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  setActiveAuthToken("token-a");
  try {
    const session = { ...emptySession(), steps: { "15": { data: { research_question: "q" } } } };
    for (const base_updated_at of [null, "2026-10-09T00:00:00.123456+00:00"]) {
      const body = { session, base_updated_at };
      await api.classroom.saveSession(body);
      const call = calls.at(-1)!;
      expect([call.url, call.init?.method]).toEqual(["/api/classroom/session", "PUT"]);
      expect(JSON.parse(String(call.init?.body))).toEqual(body);
      expect((call.init?.headers as Record<string, string>).Authorization).toBe("Bearer token-a");
    }
  } finally {
    globalThis.fetch = originalFetch;
    setActiveAuthToken(null);
  }
});

describe("tab authentication", () => {
  test("logout is local-only and has no API method", () => {
    expect("logout" in api).toBe(false);
  });

  for (const current of [true, false]) {
    test(`${current ? "current" : "stale"}-token 401 only expires its own mounted identity`, async () => {
      const originalFetch = globalThis.fetch;
      const originalToken = sessionStorage.getItem("gvcsim_token");
      const originalActive = getActiveAuthToken();
      let events = 0;
      const onExpired = () => events += 1;
      globalThis.addEventListener("gvcsim-auth-expired", onExpired);
      try {
        setActiveAuthToken("active-token");
        sessionStorage.setItem("gvcsim_token", "active-token");
        globalThis.fetch = (async () => new Response(JSON.stringify({ detail: "expired" }), {
          status: 401, headers: { "Content-Type": "application/json" },
        })) as unknown as typeof fetch;
        await expect(api.me(current ? "active-token" : "stale-token")).rejects.toThrow("expired");
        expect(getActiveAuthToken()).toBe(current ? null : "active-token");
        expect(sessionStorage.getItem("gvcsim_token")).toBe(current ? null : "active-token");
        expect(events).toBe(current ? 1 : 0);
      } finally {
        globalThis.removeEventListener("gvcsim-auth-expired", onExpired);
        setActiveAuthToken(originalActive);
        if (originalToken == null) sessionStorage.removeItem("gvcsim_token");
        else sessionStorage.setItem("gvcsim_token", originalToken);
        globalThis.fetch = originalFetch;
      }
    });
  }

  test("shared login changes cannot replace the mounted identity or mutation token", async () => {
    const originalFetch = globalThis.fetch;
    const originalToken = localStorage.getItem("gvcsim_token");
    const originalActive = getActiveAuthToken();
    let authorization: string | null = null;
    try {
      setActiveAuthToken("token-a");
      localStorage.setItem("gvcsim_token", "token-b");
      expect(getActiveAuthToken()).toBe("token-a");
      globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
        authorization = new Headers(init?.headers).get("Authorization");
        return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
      }) as typeof fetch;
      await api.classroom.saveSession({ session: emptySession(), base_updated_at: null });
      expect(String(authorization)).toBe("Bearer token-a");
    } finally {
      setActiveAuthToken(originalActive);
      if (originalToken == null) localStorage.removeItem("gvcsim_token");
      else localStorage.setItem("gvcsim_token", originalToken);
      globalThis.fetch = originalFetch;
    }
  });
});

describe("login requests", () => {
  test("times out login after 10 seconds and retries only when called again", async () => {
    const originalFetch = globalThis.fetch;
    let calls = 0;
    jest.useFakeTimers();
    globalThis.fetch = ((_input: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      if (calls > 1) {
        return Promise.resolve(new Response(JSON.stringify({
          token: "token",
          user: authUser("student"),
          expires_at: 1,
        }), { status: 200, headers: { "Content-Type": "application/json" } }));
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      });
    }) as unknown as typeof fetch;
    try {
      const stalled = api.login("student", "password");
      jest.advanceTimersByTime(30_000);
      await expect(stalled).rejects.toThrow("请求超时（30 秒）");
      expect(calls).toBe(1);
      expect((await api.login("student", "password")).token).toBe("token");
      expect(calls).toBe(2);
    } finally {
      jest.useRealTimers();
      globalThis.fetch = originalFetch;
    }
  });
});

describe("mutations", () => {
  test("times out response parsing after 120 seconds and allows a manual retry without automatic calls", async () => {
    const originalFetch = globalThis.fetch;
    let calls = 0;
    let firstSignal: AbortSignal | null = null;
    let markJsonStarted: () => void = () => undefined;
    const jsonStarted = new Promise<void>((resolve) => {
      markJsonStarted = resolve;
    });
    jest.useFakeTimers();
    globalThis.fetch = ((_input: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      if (calls > 1) {
        return Promise.resolve(new Response("{}", {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }));
      }
      firstSignal = init?.signal ?? null;
      return Promise.resolve({
        ok: true,
        json: () => {
          markJsonStarted();
          return new Promise<never>(() => undefined);
        },
      } as unknown as Response);
    }) as unknown as typeof fetch;
    try {
      const stalled = api.classroom.submitReport();
      await jsonStarted;
      jest.advanceTimersByTime(120_000);
      await expect(stalled).rejects.toThrow("请求超时（120 秒）");
      expect(firstSignal).not.toBeNull();
      expect((firstSignal as unknown as AbortSignal).aborted).toBe(true);
      expect(calls).toBe(1);
      await api.classroom.submitReport();
      expect(calls).toBe(2);
    } finally {
      jest.useRealTimers();
      globalThis.fetch = originalFetch;
    }
  });
});

describe("GET requests", () => {
  test("recovers from transient gateway failures within three attempts", async () => {
    const originalFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return calls < 3
        ? new Response("gateway busy", { status: calls === 1 ? 502 : 504 })
        : new Response(JSON.stringify(authUser("recovered")), { status: 200 });
    }) as unknown as typeof fetch;
    try {
      expect(await api.me("valid-token")).toEqual(authUser("recovered"));
      expect(calls).toBe(3);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("stops after three busy responses and never retries a mutation", async () => {
    const originalFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ detail: "busy" }), { status: 503 });
    }) as unknown as typeof fetch;
    try {
      await expect(api.me("valid-token")).rejects.toThrow("busy");
      expect(calls).toBe(3);
      await expect(api.classroom.submitReport()).rejects.toThrow("busy");
      expect(calls).toBe(4);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("cancelling a busy request stops its Retry-After wait and further attempts", async () => {
    const originalFetch = globalThis.fetch;
    const controller = new AbortController();
    let calls = 0;
    let signal: AbortSignal | null = null;
    let received!: () => void;
    const responseReceived = new Promise<void>((resolve) => { received = resolve; });
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1;
      signal = init?.signal ?? null;
      received();
      return new Response("{}", { status: 503, headers: { "Retry-After": "5" } });
    }) as typeof fetch;
    try {
      const request = api.dbMeta(controller.signal);
      await responseReceived;
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(calls).toBe(1);
      controller.abort();
      await expect(request).rejects.toThrow("请求已取消");
      expect((signal as unknown as AbortSignal).aborted).toBe(true);
      await expect(api.dbMeta(controller.signal)).rejects.toThrow("请求已取消");
      expect(calls).toBe(1);
    } finally {
      controller.abort();
      globalThis.fetch = originalFetch;
    }
  });

  test("times out a stalled GET and allows a later retry", async () => {
    const originalFetch = globalThis.fetch;
    let calls = 0;
    jest.useFakeTimers();
    globalThis.fetch = ((_input: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      if (calls > 1) {
        return Promise.resolve(new Response(JSON.stringify(authUser("after-timeout")), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }));
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      });
    }) as unknown as typeof fetch;
    try {
      const stalled = api.me("timeout-token");
      jest.advanceTimersByTime(30_000);
      await expect(stalled).rejects.toThrow("请求超时（30 秒）");
      expect(await api.me("timeout-token")).toEqual(authUser("after-timeout"));
      expect(calls).toBe(2);
    } finally {
      jest.useRealTimers();
      globalThis.fetch = originalFetch;
    }
  });
});

describe("single-entity indicator requests", () => {
  test("rejects global scope before it can call fetch", async () => {
    const originalFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    try {
      await expect(api.countryIndicatorsForCountry(2020, "")).rejects.toThrow("必须指定国家");
      await expect(api.industryIndicatorsAll(2020, "")).rejects.toThrow("必须指定国家");
      expect(calls).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("requests a complete explicit-country network page without changing global pagination", async () => {
    const originalFetch = globalThis.fetch;
    const urls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response(JSON.stringify({ total: 0, page: 1, page_size: 25, rows: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;
    try {
      await api.industryIndicators(2020, "CHN", 1, 200);
      await api.industryIndicators(2020, "", 3);
      expect(urls[0]).toBe("/api/indicators/industry/2020?page=1&page_size=200&country=CHN");
      expect(urls[1]).toBe("/api/indicators/industry/2020?page=3");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("withQuery", () => {
  test("encodes every user-controlled query value", () => {
    const url = withQuery("/api/items", {
      country: "A&B",
      sector: "C+26",
      enabled: false,
      page: 2,
      empty: "",
      missing: undefined,
    });
    expect(url).toBe("/api/items?country=A%26B&sector=C%2B26&enabled=false&page=2");
  });

  test("does not append an empty question mark", () => {
    expect(withQuery("/api/items", { country: null })).toBe("/api/items");
  });

  test("shock panel sends the typed filter and never the ambiguous only_hit parameter", async () => {
    const originalFetch = globalThis.fetch;
    let requested = "";
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requested = String(input);
      return new Response(JSON.stringify({ total: 0, page: 1, page_size: 25, rows: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;
    try {
      await api.shockPanel(2020, "sanctions", "CHN", "C26", "treated", "country_asc", 2);
      expect(requested).toContain("filter=treated");
      expect(requested).toContain("sort=country_asc");
      expect(requested).not.toContain("only_hit");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("unavailable server responses", () => {
  test("proxy failures provide a recovery message without expiring auth", async () => {
    const originalFetch = globalThis.fetch;
    const originalToken = getActiveAuthToken();
    try {
      setActiveAuthToken("still-valid");
      for (const status of [500, 502, 503, 504]) {
        globalThis.fetch = (async () => new Response("Internal Server Error", { status })) as unknown as typeof fetch;
        for (const operation of [() => api.login("student", "password"), () => api.me("still-valid"), () => api.classroom.submitReport()]) {
          await expect(operation()).rejects.toThrow("服务暂时不可用，请稍后重试");
          expect(getActiveAuthToken()).toBe("still-valid");
        }
      }
    } finally {
      globalThis.fetch = originalFetch;
      setActiveAuthToken(originalToken);
    }
  });
});

describe("errors the server does not explain", () => {
  test("a bare status is shown in Chinese with its code, never as English status text", async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () => new Response("Not Found", { status: 404, statusText: "Not Found" })) as unknown as typeof fetch;
      for (const operation of [() => api.login("student", "password"), () => api.steps(), () => api.classroom.submitReport()]) {
        const error = await operation().then(() => null, (cause: Error) => cause);
        expect(error?.message).toBe(requestFailedMessage(404));
        expect(error?.message).toContain("代码 404");
        expect(error?.message).not.toContain("Not Found");
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("a 422 field list surfaces its first error", async () => {
    expect(validationErrorMessage([{ loc: ["body", "new_password"], msg: "Value error, 密码不能全是空白字符", type: "value_error" }]))
      .toBe("密码不能全是空白字符");
    expect(validationErrorMessage([{ loc: ["body", "new_password"], msg: "String should have at least 12 characters", type: "string_too_short", ctx: { min_length: 12 } }]))
      .toBe("新密码至少 12 个字符。");
    expect(validationErrorMessage([{ loc: ["body", "username"], msg: "Field required", type: "missing" }])).toBe("请填写用户名。");
    expect(validationErrorMessage([{ loc: ["body", "unknown"], msg: "Input should be a valid integer", type: "int_parsing" }])).toBeNull();
    expect(validationErrorMessage("plain")).toBeNull();

    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () => new Response(JSON.stringify({
        detail: [{ loc: ["body", "display_name"], msg: "String should have at most 60 characters", type: "string_too_long", ctx: { max_length: 60 } }],
      }), { status: 422, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch;
      await expect(api.classroom.submitReport()).rejects.toThrow("姓名不能超过 60 个字符。");
      globalThis.fetch = (async () => new Response(JSON.stringify({ detail: [{ loc: ["query", "x"], msg: "bad", type: "x" }] }), {
        status: 422, headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch;
      await expect(api.classroom.submitReport()).rejects.toThrow("提交内容不符合要求，请检查输入后重试。");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("teacher classroom upgrade endpoints", () => {
  test("exportStudentsCsv sends Bearer auth, builds filtered query, decodes UTF-8 filename*, and handles ASCII/default fallback", async () => {
    const originalFetch = globalThis.fetch;
    const originalActive = getActiveAuthToken();
    const calls: { url: string; auth: string | null }[] = [];
    setActiveAuthToken("teacher-token");
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, auth: new Headers(init?.headers).get("Authorization") });
      if (calls.length === 1) {
        return new Response("\uFEFF姓名,分数\n张三,90\n", {
          status: 200,
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="fallback.csv"; filename*=UTF-8''${encodeURIComponent("学生进度与成绩-2026秋.csv")}`,
          },
        });
      }
      if (calls.length === 2) {
        return new Response("a,b\n", {
          status: 200,
          headers: { "Content-Disposition": 'attachment; filename="ascii-export.csv"' },
        });
      }
      return new Response("a,b\n", { status: 200 });
    }) as typeof fetch;
    try {
      const first = await api.classroom.exportStudentsCsv({
        term_id: 1,
        class_id: 11,
        q: "张",
        status: "pending",
        step_missing: 10,
      });
      expect(calls[0]).toEqual({
        url: "/api/classroom/students/export?term_id=1&class_id=11&q=%E5%BC%A0&status=pending&step_missing=10",
        auth: "Bearer teacher-token",
      });
      expect(first.filename).toBe("学生进度与成绩-2026秋.csv");
      expect(await first.blob.text()).toContain("张三,90");

      const second = await api.classroom.exportStudentsCsv({ status: "all", q: "" });
      expect(calls[1].url).toBe("/api/classroom/students/export");
      expect(second.filename).toBe("ascii-export.csv");

      const third = await api.classroom.exportStudentsCsv();
      expect(third.filename).toBe("学生进度与成绩.csv");
    } finally {
      globalThis.fetch = originalFetch;
      setActiveAuthToken(originalActive);
    }
  });

  test("exportStudentsCsv expires active auth on 401 and surfaces Chinese error on 422", async () => {
    const originalFetch = globalThis.fetch;
    const originalActive = getActiveAuthToken();
    let expired = 0;
    const onExpired = () => { expired += 1; };
    globalThis.addEventListener("gvcsim-auth-expired", onExpired);
    try {
      setActiveAuthToken("t-exp");
      globalThis.fetch = (async () => new Response(JSON.stringify({ detail: "登录已过期" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch;
      await expect(api.classroom.exportStudentsCsv()).rejects.toThrow("登录已过期");
      expect(expired).toBe(1);
      expect(getActiveAuthToken()).toBeNull();

      globalThis.fetch = (async () => new Response(JSON.stringify({ detail: "状态参数无效" }), {
        status: 422,
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch;
      await expect(api.classroom.exportStudentsCsv({ step_missing: 99 })).rejects.toThrow("状态参数无效");
    } finally {
      globalThis.removeEventListener("gvcsim-auth-expired", onExpired);
      globalThis.fetch = originalFetch;
      setActiveAuthToken(originalActive);
    }
  });

  test("studentProgress and batchEnrollment call the expected classroom endpoints with Bearer auth", async () => {
    const originalFetch = globalThis.fetch;
    const originalActive = getActiveAuthToken();
    const calls: { url: string; method: string; auth: string | null; body: unknown }[] = [];
    setActiveAuthToken("teacher-tok");
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        auth: new Headers(init?.headers).get("Authorization"),
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;
    try {
      await api.classroom.studentProgress(42);
      await api.classroom.batchEnrollment({ account_ids: [1, 2], term_id: 3, class_id: 11 });
      expect(calls).toEqual([
        { url: "/api/classroom/students/42/progress", method: "GET", auth: "Bearer teacher-tok", body: null },
        {
          url: "/api/classroom/students/batch-enrollment",
          method: "POST",
          auth: "Bearer teacher-tok",
          body: { account_ids: [1, 2], term_id: 3, class_id: 11 },
        },
      ]);
    } finally {
      globalThis.fetch = originalFetch;
      setActiveAuthToken(originalActive);
    }
  });

  test("industryTrends and teachingIndustries encode query params and cache release-constant default calls", async () => {
    const originalFetch = globalThis.fetch;
    const originalActive = getActiveAuthToken();
    const urls: string[] = [];
    setActiveAuthToken("student-tok");
    clearReleaseConstantCache();
    globalThis.fetch = (async (input: string | URL | Request) => {
      urls.push(String(input));
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;
    try {
      await api.industryTrends({ country: "CHN", metric: "export_exposure_usa", postWindow: "pre_covid" });
      await api.teachingIndustries();
      await api.teachingIndustries(); // cached via getOnce
      await api.teachingIndustries("CAN"); // scoped country bypasses default cache
      expect(urls).toEqual([
        "/api/indicators/industry-trends?country=CHN&metric=export_exposure_usa&post_window=pre_covid",
        "/api/regression/teaching-industries",
        "/api/regression/teaching-industries?country=CAN",
      ]);
    } finally {
      clearReleaseConstantCache();
      globalThis.fetch = originalFetch;
      setActiveAuthToken(originalActive);
    }
  });
});
