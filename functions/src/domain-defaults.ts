import { PARCEL_DEFAULTS } from "./parcel-rules";
import { MAPS_DEFAULTS } from "./maps/approved";

/** Defaults mirror PRD v6.0 section 8.4 (+ Parcels v2 §3/§9/§17); the live values are in platformConfig/default. */
export const DEFAULT_CONFIG = {
  ...PARCEL_DEFAULTS,
  flatPlatformFeeKwacha: 5, buyerServiceFeePct: 0, riderPlatformFeePct: 8, socialFundPct: 5,
  socialFundMilestoneDeliveries: 0, heroBonusPct: 10,
  // Weekly Earnings Target bonus: target above the threshold and reached → pct of the platform's delivery revenue from that week (0 = off).
  weeklyTargetBonusPct: 20, weeklyTargetBonusMinTargetNgwee: 300_000, paymentProcessingPct: 0,
  parcelListingFee: 5, insurancePremiumPct: 2, insuranceMaxDeclaredValue: 20000, agentPlatformCutPct: 5,
  sellerRegistrationFee: 10, riderWithdrawalFee: 15, minWithdrawal: 20, broadcastTimeoutMin: 5,
  // Seller orders: riders are called when the seller taps Confirm & pack (not at payment). Packed orders wait longer for a
  // rider and also reach online riders near the pickup outside its zones; unpacked orders remind the seller, then alert ops.
  broadcastOnPack: true, packedBroadcastTimeoutMin: 30, nearbyRiderKm: 10, packReminderMin: 30, packAlertMin: 45,
  // Paid orders the seller hasn't confirmed (Confirm & pack) are cancelled with a full refund this many minutes after placement.
  unconfirmedCancelMin: 60,
  // Delivery demand map (all categories + parcels): heat thresholds on unassigned pressure, goods that need a motorbike or
  // car (no product weights are recorded), and busy-zone alerts (riders choose categories; deduplicated and rate-limited).
  demandLevelThresholds: [3, 8, 15], demandBulkyCategories: ["Furniture", "Building materials"], demandAlertsEnabled: true,
  demandAlertMinUnassigned: 6, demandAlertZoneRepeatMin: 60, demandAlertGapMin: 20, demandAlertMaxPer3h: 3, demandAlertMaxKm: 12,
  autoConfirmHours: 48, maxConcurrentDeliveries: 4, dispatchCountdownSec: 15, pinMaxAttempts: 5,
  pinLockMinutes: 30, sqMaxAttempts: 5, sqLockMinutes: 30, referralSharePct: 20, referralFlatBonusKwacha: 0,
  shareLinkExpiryDays: 3, minAppVersion: 1,
  // v6.2 paid promotions (kwacha) and how often a boost may appear
  boostLocalPerDay: 20, boostRegionalPerDay: 45, boostNationalPerDay: 90, storyPrice24h: 10, boostFrequencyCap: 3, boostSlotsPerPage: 2,
  /** Feed/search lift for listings by blue-tick sellers or agents (0–0.5; 0 turns it off). */
  verifiedRankBoost: 0.15,
  // Orders above maxPaymentKwacha are paid in parts, each at most that much (a network's own limit, 0 = none, can only lower it).
  // Part-paid orders have partPayHours to finish (cars and property: partPayHandoverHours), then partPayGraceHours, then close with a full refund.
  maxPaymentKwacha: 10_000, maxPaymentAirtelKwacha: 0, maxPaymentMtnKwacha: 0, maxPaymentZamtelKwacha: 0, partPayHours: 72, partPayHandoverHours: 168, partPayGraceHours: 24,
  unpaidOrderCancelMin: 30, signupOtpRequired: true,
  // Lipila withdrawals: wait this long for the callback before reconciling with a status lookup
  withdrawalWebhookTimeoutSec: 300,
  // Listing Studio (Gemini + Deepgram + ElevenLabs + Cloudinary + Runway)
  studioEnabled: true, studioAutoStart: true, studioAutoApply: true, studioVoiceoverEnabled: true, studioRunwayEnabled: true, studioCaptionsEnabled: true,
  studioBackgroundRemoval: false, studioVideoBackground: false, restaurantAcceptMinutes: 5, restaurantAutoCancelMinutes: 10, restaurantPrepMinutes: 20, studioDailyCapVideoBackground: 30, studioVideoBgPerSellerPerDay: 2, studioMaxJobsPerSellerPerDay: 5, studioDailyCapRunway: 100, studioDailyCapVoiceover: 500,
  // Open Network (partner API): Express premium on SeloNachipa's delivery fee; daily AI media caps per partner
  // Opt-in pickup SMS at checkout / parcel creation (ngwee). An SMS coupon waives it.
  pickupSmsFeeNgwee: 150,
  openExpressPremiumPct: 25, openStudioDailyCap: 50, openAdDailyCap: 200,
  // Google Maps: delivery fee engine (base K45 + K5.50/km), kill switches, caps, rerouting
  ...MAPS_DEFAULTS,
};
export type PlatformConfig = typeof DEFAULT_CONFIG;

/** Built-in 12-question bank (same IDs as the Android app and seed script). Firestore wording overrides it. */
export const SECURITY_QUESTION_BANK: Record<string, string> = {
  q_mother_maiden_name: "What is your mother's maiden name?",
  q_first_school: "What was the name of your first school?",
  q_favourite_dish: "What is your favourite traditional Zambian dish?",
  q_birth_town: "What is the name of the village or town where you were born?",
  q_childhood_nickname: "What was your childhood nickname?",
  q_best_friend: "What is the first name of your best friend growing up?",
  q_favourite_teacher: "What is the name of your favourite teacher?",
  q_first_phone: "What was the make of your first phone?",
  q_father_first_name: "What is your father's first name?",
  q_childhood_street: "What is the name of the street you grew up on?",
  q_football_team: "What is your favourite football team?",
  q_first_job: "What was your first job?",
};
