import { describe, expect, it } from "vitest";
import { cleanSpot, pickupDescription, roadFromAddress } from "../src/shop-location";

describe("shop location for riders", () => {
  it("reads the road from a geocoded address", () => {
    expect(roadFromAddress("34774 Alick Nkhata Rd, Lusaka, Zambia")).toBe("Alick Nkhata Rd");
    expect(roadFromAddress("Plot 12 Burma Road, Kabwata, Lusaka")).toBe("Burma Road");
    expect(roadFromAddress("Kabwata Market, Lusaka")).toBe(""); // not a road
  });
  it("builds the line a rider follows", () => {
    expect(pickupDescription(cleanSpot({ area: "Kabwata Market", standNo: "14", road: "Burma Road", landmark: "Shoprite Kabwata" })))
      .toBe("Kabwata Market, Stand 14 · on Burma Road · near Shoprite Kabwata");
    expect(pickupDescription(cleanSpot({ area: "Comesa Market", standNo: "Shop B7", address: "Lumumba Rd, Lusaka" })))
      .toBe("Comesa Market, Shop B7 · on Lumumba Rd");
    expect(pickupDescription(cleanSpot({ landmark: "Total filling station", address: "Great East Rd, Lusaka" }), "Mwila Hardware"))
      .toBe("Mwila Hardware · on Great East Rd · near Total filling station");
    expect(pickupDescription(null)).toBe("");
  });
});
describe("no repeated stand number", () => {
  it("doesn't say the stand twice", () => {
    expect(pickupDescription({ area: "Kabwata Market, Stand 14", standNo: "Stand 14", road: "Burma Road" })).toBe("Kabwata Market, Stand 14 · on Burma Road");
    expect(pickupDescription({ area: "Kabwata Market, Stand 14", standNo: "14" })).toBe("Kabwata Market, Stand 14");
  });
});
