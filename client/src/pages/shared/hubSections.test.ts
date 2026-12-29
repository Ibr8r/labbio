import { describe, expect, it } from "vitest";
import { hubSection, hubTarget } from "./hubSections";

const r = { projectId: "P1", requestId: "R1", contractId: "C1", invoiceIds: ["I1", "I2"], disputeIds: ["D1"], conversationIds: ["M1"] };

describe("project page sections", () => {
  it("reads the addresses written before the sections were separated", () => {
    expect(hubSection("delivery")).toBe("deliveries");
    expect(hubSection("billing")).toBe("invoices");
    expect(hubSection("payments")).toBe("stages");
    expect(hubSection("discussion")).toBe("messages");
    expect(hubSection("changes")).toBe("changes");
    expect(hubSection("nothing")).toBeNull();
    expect(hubSection(null)).toBeNull();
  });
  it("opens this project's own records in place", () => {
    expect(hubTarget("/app/contracts/C1", "/app", r)).toEqual({ section: "contract" });
    expect(hubTarget("/app/invoices/I2?org=x", "/app", r)).toEqual({ section: "invoices", doc: "I2" });
    expect(hubTarget("/app/disputes/D1", "/app", r)).toEqual({ section: "disputes", doc: "D1" });
    expect(hubTarget("/app/messages/M1", "/app", r)).toEqual({ section: "messages", doc: "M1" });
    expect(hubTarget("/app/requests/R1", "/app", r)).toEqual({ section: "request" });
    expect(hubTarget("/app/projects/P1?tab=billing", "/app", r)).toEqual({ section: "invoices", doc: undefined });
  });
  it("leaves every other link alone", () => {
    for (const href of ["/app/projects", "/app/projects/P2", "/app/invoices/I9", "/company/contracts/C1", "/app/requests/R1?tab=offers", "/app/contracts/C1/edit", "/api/pdf/invoice/I1"]) expect(hubTarget(href, "/app", r)).toBeNull();
  });
});
