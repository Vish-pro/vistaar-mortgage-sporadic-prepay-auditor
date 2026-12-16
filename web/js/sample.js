// The built-in sample: a ₹45 lakh floating-rate home loan taken in 2019, with the rate moving the way
// Indian repo-linked home loan rates did, an April bonus prepayment, one larger prepayment and a
// planned monthly top-up. Figures are illustrative, not any bank's actual rates.
export const SAMPLE_NAME = "Sample: ₹45 lakh home loan";

export function sampleState() {
  return {
    name: SAMPLE_NAME,
    loan: { currency: "INR", start: "2019-05-10", amount: "4500000", rate: "8.5", years: "20", months: "0", firstEmi: "", rounding: "up", actualEmi: "", chargePct: "0" },
    events: [
      { id: "s1", type: "rate", date: "2020-06-01", rate: "7.2", mode: "tenure", to: "", every: "", amount: "" },
      { id: "s2", type: "annual", date: "2021-04-15", amount: "150000", mode: "tenure", to: "2028-04-15", every: "", rate: "" },
      { id: "s3", type: "rate", date: "2022-07-01", rate: "7.75", mode: "tenure", to: "", every: "", amount: "" },
      { id: "s4", type: "rate", date: "2022-12-01", rate: "8.9", mode: "tenure", to: "", every: "", amount: "" },
      { id: "s5", type: "rate", date: "2023-06-01", rate: "9.15", mode: "tenure", to: "", every: "", amount: "" },
      { id: "s6", type: "prepay", date: "2023-10-20", amount: "300000", mode: "emi", to: "", every: "", rate: "" },
      { id: "s7", type: "rate", date: "2025-06-01", rate: "8.4", mode: "tenure", to: "", every: "", amount: "" },
      { id: "s8", type: "recurring", date: "2026-01-10", amount: "10000", mode: "tenure", to: "2030-12-10", every: "monthly", rate: "" },
    ],
    refi: { date: "2027-01-10", rate: "7.5", years: "", months: "", processing: "10000", other: "7500", foreclosure: "0", rollIn: false },
  };
}
