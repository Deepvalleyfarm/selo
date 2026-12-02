/**
 * Where exactly a shop is, in words a rider can follow: area or market, shop / stand number, the road it is on and the
 * nearest landmark — e.g. "Kabwata Market, Stand 14 · on Burma Road · near Shoprite Kabwata".
 */
export interface ShopSpot { area?: string | null; standNo?: string | null; road?: string | null; landmark?: string | null; address?: string | null }

const t = (v: unknown, n: number) => String(v ?? "").trim().replace(/\s+/g, " ").slice(0, n);

/** "34774 Alick Nkhata Rd, Lusaka, Zambia" → "Alick Nkhata Rd" (house numbers and town dropped). */
export function roadFromAddress(address: unknown): string {
  const first = t(address, 200).split(",")[0] ?? "";
  const road = first.replace(/^(plot|stand|house|no\.?)?\s*[\d/-]+[a-z]?\s+/i, "").trim();
  return /\b(rd|road|street|st|avenue|ave|drive|dr|way|close|crescent|lane|ln|highway|hwy|boulevard|blvd)\b/i.test(road) ? road : "";
}

export function cleanSpot(d: any): ShopSpot {
  return { area: t(d?.area, 60) || null, standNo: t(d?.standNo, 20) || null, road: t(d?.road, 80) || roadFromAddress(d?.address) || null,
    landmark: t(d?.landmark, 80) || null, address: t(d?.address, 200) || null };
}

/** The rider's pickup line. Falls back to whatever is known (address, then nothing). */
export function pickupDescription(s: ShopSpot | null | undefined, shopName?: string | null): string {
  if (!s) return "";
  let stand = s.standNo ? (/^\d/.test(s.standNo) ? `Stand ${s.standNo}` : s.standNo) : "";
  const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (stand && s.area && norm(s.area).includes(norm(stand))) stand = ""; // the place name already says it
  const place = [s.area, stand].filter(Boolean).join(", ");
  const parts = [place || (shopName ?? ""), s.road ? `on ${s.road}` : "", s.landmark && s.landmark !== s.area ? `near ${s.landmark}` : ""].filter(Boolean);
  return parts.length ? parts.join(" · ") : (s.address ?? "");
}
