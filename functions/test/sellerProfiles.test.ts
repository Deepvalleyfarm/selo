import { describe, expect, it } from "vitest";
import { activeOf, profilesOf } from "../src/sellerProfiles";

const counts = { general: 4, car: 2, property: 1 };
describe("seller profiles on one account", () => {
  it("a general seller has only the shop", () => {
    const p = profilesOf({ storeName: "Mama Bupe's" }, null, null, counts);
    expect(p.map((x) => x.id)).toEqual(["GENERAL"]);
    expect(p[0]).toMatchObject({ name: "Mama Bupe's", listings: 4, postRoute: "addListing" });
  });
  it("adds car and property profiles, each individual or corporate, with their own routes and counts", () => {
    const p = profilesOf({ storeName: "Shop" }, { kind: "DEALERSHIP", businessName: "Tembo Motors", status: "VERIFIED" },
      { kinds: ["OWNER"], displayName: "Bupe Homes", status: "APPROVED" }, counts);
    expect(p.map((x) => x.id)).toEqual(["GENERAL", "CAR", "PROPERTY"]);
    expect(p[1]).toMatchObject({ entity: "CORPORATE", name: "Tembo Motors", listings: 2, route: "dealerHome", postRoute: "dealerVehicle/new" });
    expect(p[2]).toMatchObject({ entity: "INDIVIDUAL", listings: 1, route: "propertySeller/home", postRoute: "propertyEdit/new" });
    expect(profilesOf({}, { kind: "PRIVATE", contactName: "Bupe" }, { kinds: ["AGENCY"] }, counts).slice(1).map((x) => x.entity)).toEqual(["INDIVIDUAL", "CORPORATE"]);
  });
  it("the active profile falls back to the shop when the remembered one doesn't exist", () => {
    const p = profilesOf({}, { kind: "PRIVATE" }, null, counts);
    expect(activeOf("CAR", p)).toBe("CAR");
    expect(activeOf("PROPERTY", p)).toBe("GENERAL");
    expect(activeOf(undefined, p)).toBe("GENERAL");
  });
});
