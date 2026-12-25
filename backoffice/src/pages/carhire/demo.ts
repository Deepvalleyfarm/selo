/** Demo stand-ins for the Car Hire page (illustrative only; no real operators, vehicles or prices). */
const cfg = { countries: { ZM: false }, bookingPayments: {}, confirmHours: 24, quoteHours: 48, payHours: 24, graceDays: 3, maxDays: 120, minLeadMin: 60, maxAheadDays: 180, makerChecker: true };
const streams = [["vehicle_subscription", "Vehicle subscription"], ["rental_commission", "Rental commission"], ["booking_fee", "Booking fee"], ["featured_listing", "Featured listing"],
  ["cancellation_fee", "Cancellation fee"]].map(([id, label]) => ({ id, label }));
const cats: any[] = [];
const policies: any[] = [];
export const carHireDemoFns: Record<string, (d: any) => unknown> = {
  admin_hire_overview: () => ({ operators: { pending: 0, verified: 0 }, vehicles: { pending: 0, approved: 0 }, bookings: { pendingOperator: 0, awaitingPayment: 0, paid: 0 }, exceptions: 0, policiesPending: policies.filter((p) => p.status === "PENDING_APPROVAL").length, config: cfg }),
  admin_hire_config: () => ({ config: cfg, streams, states: [] }),
  admin_hire_configSave: (d) => { Object.assign(cfg, { ...d, countries: { ...cfg.countries, ...(d.countries ?? {}) }, bookingPayments: { ...cfg.bookingPayments, ...(d.bookingPayments ?? {}) } }); return { config: cfg }; },
  admin_hire_categories: () => ({ categories: cats, suggested: ["Small car", "Sedan", "SUV", "4x4", "Luxury", "Executive", "Pickup", "Van / minibus", "Truck"] }),
  admin_hire_categorySave: (d) => { const id = d.id ?? String(d.name).toLowerCase().replace(/[^a-z0-9]+/g, "_"); const c = cats.find((x) => x.id === id); if (c) Object.assign(c, d); else cats.push({ id, active: true, sort: 100, ...d }); return { id }; },
  admin_hire_policies: () => ({ policies }),
  admin_hire_policySave: (d) => { const id = `demo${policies.length + 1}`; policies.unshift({ id, ...d, status: "DRAFT", version: 1, createdByEmail: "demo@selonachipa.zm" }); return { id, version: 1 }; },
  admin_hire_policySubmit: (d) => { const p = policies.find((x) => x.id === d.id); if (p) p.status = "PENDING_APPROVAL"; return { status: "PENDING_APPROVAL" }; },
  admin_hire_policyDecide: () => { throw new Error("A second admin must approve this (maker-checker)."); },
  admin_hire_policyRetire: (d) => { const p = policies.find((x) => x.id === d.id); if (p) p.status = "RETIRED"; return { status: "RETIRED" }; },
  admin_hire_operators: () => ({ operators: [] }),
  admin_hire_vehicles: () => ({ vehicles: [] }),
  admin_hire_bookings: () => ({ bookings: [] }),
  admin_hire_exceptions: () => ({ exceptions: [] }),
  admin_hire_disputes: () => ({ cases: [] }),
  admin_hire_clauses: () => ({ clauses: [] }),
  admin_hire_compliance: () => ({ vehicles: [] }),
  admin_hire_mgmt: () => ({ agreements: [] }),
  admin_svc_providers: () => ({ providers: [], docLinks: {} }),
  admin_svc_jobs: () => ({ jobs: [] }),
  admin_ev_stations: () => ({ stations: [] }),
  admin_hire_corporates: () => ({ accounts: [] }),
  admin_svc_config: () => ({ config: { countries: { ZM: false }, payments: {}, hidden: [], respondHours: 24, roadsideMinutes: 30, roadsideKm: 30, acceptHours: 48 },
    categories: [["mechanical", "Mechanical repairs"], ["tyres", "Tyres & puncture repair"], ["roadside", "Roadside assistance"]].map(([id, name]) => ({ id, name })) }),
};
