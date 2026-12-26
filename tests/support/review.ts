/** Independent engineering review of a delivery without computational claims. */
export const passingReview = {
  engineering: { mode: "independent", reviewer_id: "session:reviewer", verdict: "pass" },
  scientific: { mode: "not_applicable", reason: "No computational conclusions." },
} as const;
