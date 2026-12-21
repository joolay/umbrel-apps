"use strict";
// Benefit Guide (owner, 18/12/2026): what each medical aid pays for in basic dentistry, read from the scheme's own published benefit guide (source on each card).
// "Not in the guide" means the code or limit is not printed in the document that was read; it does NOT mean the scheme refuses it. Schemes change these every year and the Scheme Rules prevail.
// To change a row, edit this file (rows are plain text) and raise the version.
const CODES = [
  { code: "8937", what: "Surgical removal of a tooth (Polmed's guide)" },
  { code: "8131", what: "" },
  { code: "8132", what: "Removal of the nerve for relief of pain (Discovery KeyCare's guide)" },
  { code: "8941", what: "Surgical removal of an impacted tooth, first tooth (Polmed's guide)" },
];
const S = (state, text) => ({ state, text });   // state: yes | limited | no | none (not in the guide)
const GUIDE = [
  { id: "discovery-keycare", scheme: "Discovery Health", options: ["KeyCare (all KeyCare plans)"], extra: [{ name: "Other Discovery plans (Classic, Comprehensive, Smart, Essential)", text: "Basic dentistry is paid from the member's savings or Above Threshold Benefit, so it depends on the funds left. Not researched plan by plan." }], name: "Discovery Health, KeyCare plans", year: 2026, source: "Discovery KeyCare dentistry benefit 2026", url: "https://eb.aon.co.za/media/uyzfra02/keycare-dentistry-benefit.pdf",
    cleanings: "Twice a year, any mix of 8155 and 8159, not within 180 days of the last one. 8159 only from age 12; 8155 for all ages.",
    fillings: "One filling per tooth number in 9 months, subject to clinical guidelines. Amalgam 8341-8344 (back teeth), resin 8351-8354 (front teeth) and 8367-8370 (back teeth).",
    extractions: "8201 for the first tooth in each quadrant and 8202 for each extra tooth. No number limit is printed.",
    codes: { 8937: S("none", "Not in the guide"), 8131: S("none", "Not in the guide"), 8132: S("limited", "Emergencies only, one per visit. Root canal therapy is listed as not covered."), 8941: S("none", "Not in the guide") },
    other: "Other Discovery plans (Classic, Comprehensive, Smart, Essential and so on) pay basic dentistry from the member's savings or Above Threshold Benefit, so it depends on the funds left. Not researched plan by plan." },
  { id: "polmed", scheme: "Polmed", options: ["Aquarium", "Marine"], name: "Polmed, Aquarium and Marine", year: 2026, source: "Polmed 2026 DENIS Dental Guide", url: "https://www.polmed.co.za/wp-content/uploads/2026/02/2026-DENIS-Dental-Guide.pdf",
    cleanings: "Two scale and polishes a year (once every 6 months), code 8155 or 8159, under managed care protocols.",
    fillings: "One filling per tooth every 720 days, paid at the Polmed Dental Tariff. Several fillings may need a treatment plan and X-rays. Not covered: fillings for abrasion, attrition, erosion or fluorosis, and polishing of restorations.",
    extractions: "Covered at the Polmed Dental Tariff under managed care protocols. No number limit is printed. Not covered: root canal therapy on third molars or baby teeth.",
    codes: { 8937: S("limited", "Aquarium: paid from the out-of-hospital limit, needs pre-authorisation. Marine: not listed by code; chair-side surgery is covered under the Specialised Dentistry family limit."), 8131: S("none", "Not in the guide"), 8132: S("none", "Not in the guide"), 8941: S("limited", "Aquarium: paid from Risk, needs pre-authorisation. Marine: not listed by code; maxillo-facial surgery needs pre-authorisation and uses the Specialised Dentistry family limit.") },
    other: "Check-ups: two a year (once every 6 months); the first (8101) comes from the Preventative Care Benefit and the second from the dental sublimit." },
  { id: "bestmed", scheme: "Bestmed", options: ["Beat 2", "Beat 3", "Beat 3 Plus", "Beat 4"], name: "Bestmed, Beat 2, 3, 3 Plus and 4", year: 2026, source: "Bestmed preventative care summary 2026", url: "https://www.bestmed.co.za/-/media/project/bestmed/downloads/member_guides/2026/preventative-care-summary-2026.pdf",
    cleanings: "Scaling and/or polishing twice a year, about every 6 months from the date of service, all ages.",
    fillings: "Not in the preventative summary that was read.",
    extractions: "Not in the preventative summary that was read.",
    codes: { 8937: S("none", "Not in the guide"), 8131: S("none", "Not in the guide"), 8132: S("none", "Not in the guide"), 8941: S("none", "Not in the guide") },
    other: "Full-mouth exam once a year from age 12 (twice a year under 12). Fluoride twice a year. 2 intra-oral X-rays a year; full-mouth every 36 months. Fissure sealing up to age 21. Benefits may need pre-authorisation. This is the preventative summary only, not the full dental schedule." },
  { id: "resolution", scheme: "Resolution Health", options: ["Progressive Flex"], name: "Resolution Health, Progressive Flex", year: 0, source: "Resolution Health Progressive Flex benefit schedule (year not shown)", url: "https://issuu.com/resolutionhealth/docs/progressive_flex_benefit_schedule/5",
    cleanings: "Two scale and polishes a year per beneficiary.",
    fillings: "100% of Scheme rate, once per tooth in a 1-year cycle. More than 5 fillings need a treatment plan and X-rays. Replacing amalgam with composite is not covered.",
    extractions: "100% of Scheme rate. No number limit is printed.",
    codes: { 8937: S("none", "Not in the guide"), 8131: S("none", "Not in the guide"), 8132: S("none", "Not in the guide"), 8941: S("none", "Not in the guide") },
    other: "Two check-ups and two emergency consultations a year. Root canal therapy at 100% of Scheme rate, no limit printed. No adult fluoride. Check which year this schedule is for." },
  { id: "gems", scheme: "GEMS", options: ["Sapphire", "Beryl"], name: "GEMS (Sapphire and Beryl)", year: 0, source: "GEMS notice for providers (provider.momentum.co.za)", url: "https://provider.momentum.co.za/default.aspx?Page=4030",
    cleanings: "One dental event every 6 months per beneficiary: the consultation, fillings, fluoride, cleaning, scaling and polishing all count as that one event. Older notices say preventative events went from one to two a year in 2016.",
    fillings: "Part of the one dental event every 6 months. No separate number found.",
    extractions: "Not found in what was read.",
    codes: { 8937: S("none", "Not found"), 8131: S("none", "Not found"), 8132: S("none", "Not found"), 8941: S("none", "Not found") },
    other: "Sapphire and Beryl use a Designated Service Provider network and have no specialised dentistry. Ruby, Emerald and Onyx not read. This notice is old: check the current benefit guide." },
  { id: "momentum-ingwe", scheme: "Momentum Medical Scheme", options: ["Ingwe"], name: "Momentum Medical Scheme, Ingwe", year: 0, source: "Momentum Medical Scheme, focus on the dental benefit", url: "https://knowledge.momentum.co.za/help/focus-on-the-dental-benefit",
    cleanings: "Preventative dental care is paid up to R380 per beneficiary (dentists, dental therapists and oral hygienists), so how many cleanings depends on that benefit.",
    fillings: "Basic dentistry (examinations, fillings, X-rays) is covered; no number found.",
    extractions: "Basic dentistry (extractions) is covered; no number found.",
    codes: { 8937: S("none", "Not found"), 8131: S("none", "Not found"), 8132: S("none", "Not found"), 8941: S("none", "Not found") },
    other: "In-hospital dental care needs pre-authorisation and has a co-payment. Other Momentum options not read." },
];
const NOT_RESEARCHED = ["Bonitas", "Medihelp", "Fedhealth", "Medshield", "Bankmed", "KeyHealth", "Sizwe Hosmed", "Profmed", "LA Health", "Genesis", "Medimed", "Topmed", "Sisonke", "Prime Cure"];
module.exports = { VERSION: 2, CODES, GUIDE, NOT_RESEARCHED, NOTE: "Read from each scheme's own published guide on 18/12/2026. \"Not in the guide\" means the document that was read does not print it, not that the scheme refuses it. These change every year and the Scheme Rules prevail: confirm with the scheme before telling a patient." };
