# Skin assessment reference — dermatologist methods vs. this app

Source: user-provided dermatology examination overview (clinical exam,
dermoscopy, Wood's lamp, Visia-style digital analysis, lab tests, clinical
signs, bioengineering measurements, ABCDE rule), saved 2026-12-12.

Purpose: map real dermatologist techniques to what a phone-camera app can
and cannot do, so features stay honest (cosmetic screening aid, NOT a
diagnosis) and red flags escalate to a real dermatologist.

## Mapping table

| Dermatologist method | In this app | Status |
|---|---|---|
| Visual exam: color, texture, distribution (T-zone/cheeks/chin) | Face scan + issue areas (T-zone, cheeks, chin/jawline already in `skinAnalysis.ts` areas) | Done (areas are estimated) |
| Acne lesion types + counting + severity grading | YOLO acne detector trained on ACNE04 (whitehead/blackhead/papule/pustule/nodule/cyst with boxes) | In progress (model downloaded, converting to on-device) |
| Oiliness / sebum amount | Shine/specular estimation from photo (proxy only) | Approximate estimate, never a measurement |
| Dryness / scaling / dead-cell buildup | Texture/scale estimation from photo (proxy only) | Approximate estimate |
| Redness (vascular vs. hemorrhage — diascopy) | Redness estimation from color; cannot do pressure test | Partial; label as estimate |
| Pigmentation / dark spots | Dark-spot detection (Gemini issue type `dark_spot`) | Partial |
| Moles screening — ABCDE rule (Asymmetry, Border, Color, Diameter >6mm, Evolving) | Planned mole module; any suspicious/changing mole MUST show "see a dermatologist" warning, never a diagnosis | Planned (HAM10000 is CC BY-NC — research only) |
| Visia / Observ multi-spectral analysis (pores, wrinkles, hidden pigmentation, sun damage) | Software approximations: pore visibility, wrinkle texture, pigmentation contrast from a well-lit photo | Planned (estimates, not clinical measurements) |
| Dermatoscope (polarized light, subsurface pigment/vessels/follicles) | Guided dermatoscope photo mode in `ClinicExamScreen` for a clip-on lens: ABCDE screening of the captured lesion photo with automatic referral warnings (screening aid only) | Integrated (needs clip-on lens hardware) |
| Wood's lamp (UV fluorescence colors) | Guided Wood's lamp photo mode: capture with an external 365nm UV flashlight in a dark room (the phone cannot emit UV) and interpret the fluorescence colors per the table above | Integrated (needs UV flashlight hardware) |
| TEWL / Corneometer / Sebumeter / Cutometer (physical barrier measurements) | Manual entry panel for clinic device readings (saved on-device with history); photo-based values elsewhere remain labelled estimates, never measurements | Integrated as manual entry + estimates |
| Palpation (thickness, moisture, sub-surface lumps) | Not possible in an app; noted in the visit report for the doctor to assess in person | Out of scope — in-person only |
| Clinical signs (Auspitz, Nikolsky, Darier, dermatographism) | Physical maneuvers the doctor performs during the visit; the app's report prompts them | Out of scope — in-person only |
| Lab tests (KOH prep, culture, patch test, biopsy, Tzanck) | Cannot be performed by an app; the generated visit report lists them as tests the dermatologist may order, with the intake history + photos attached | Integrated as referral workflow |
| Hair/nail exam (hair-pull test, trichoscopy, nailfold capillaroscopy) | Face-only app | Out of scope |
| Total-body photography + before/after tracking | Face scan history with progress comparison (already in app, in-memory) | Done (needs persistent storage) |
| Internal-disease skin signs (acanthosis nigricans, jaundice) | Must NOT be screened/diagnosed by this app | Out of scope — referral only |

## Safety rules for the app (non-negotiable)

1. Cosmetic screening aid only. Always show the medical disclaimer
   (`MedicalDisclaimer` component) before results.
2. Red flags → show a clear "see a dermatologist" message and stop
   cosmetic recommendations:
   - a mole that is new, changing, bleeding, or irregular in color/border;
   - a sore/spot that does not heal, or grows rapidly;
   - severe nodular/cystic acne, blistering, or a rapidly spreading rash;
   - signs of infection (increasing pain, warmth, pus, fever).
3. Never present photo-based estimates (oiliness, dryness, pores,
   pigmentation depth, sun damage) as clinical measurements.
4. Never claim to detect fungal/bacterial infection, eczema/psoriasis
   diagnosis, skin cancer, or internal diseases.
5. Academic-only datasets (ACNE04 academic use; HAM10000 CC BY-NC) must
   not be used in a commercial release without permission — see
   `ml_backend/data/sources/DATA_SOURCES.md`.

## Suggested next features from this reference (priority order)

1. Real lesion detection + counting + severity (ACNE04 YOLO on-device).
2. Red-flag referral screen in scan results (ABCDE-style mole warning +
   severe-acne referral).
3. Photo-based estimates panel: oiliness, dryness, redness, dark spots,
   wrinkles, pores — each labelled "estimate".
4. Persistent scan history + progress comparison photos.
5. (Later, hardware-dependent) clip-on dermatoscope support for mole photos.
