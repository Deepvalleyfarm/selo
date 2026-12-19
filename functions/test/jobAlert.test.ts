import { describe, expect, it } from "vitest";

describe("ringing job alerts", () => {
  it("are data-only and high priority, so the app itself rings and shows the full-screen alert", async () => {
    const { jobAlertMessage, pushMessage, RIDER_JOB_TYPES } = await import("../src/util");
    const m = jobAlertMessage("New delivery job", "Your Earnings: K25 · Lilanda → Woodlands", "NEW_ORDER_AVAILABLE", "selo://rider/jobs/SNC-1") as any;
    expect(m.notification).toBeUndefined();
    expect(m.android.notification).toBeUndefined();
    expect(m.android.priority).toBe("high");
    expect(m.data).toEqual({ type: "NEW_ORDER_AVAILABLE", title: "New delivery job", body: "Your Earnings: K25 · Lilanda → Woodlands", deepLink: "selo://rider/jobs/SNC-1", jobAlert: "1" });
    expect(RIDER_JOB_TYPES).toEqual(expect.arrayContaining(["NEW_ORDER_AVAILABLE", "NEW_TRIP"]));
    // Older app versions keep the visible notification.
    expect(pushMessage("t", "b", "NEW_ORDER_AVAILABLE").notification).toEqual({ title: "t", body: "b" });
  });
});
