# Legal documents

## Territorial Franchise and Platform Operating Agreement (draft for counsel)

- `Territorial-Franchise-and-Platform-Operating-Agreement.docx` / `.txt` — the standard draft, Schedules A and B shown with the recommended Zambia values.
- Source of truth: `functions/src/franchise/standardAgreement.ts`. The files here are generated from it.

**On the platform**
- Back office → Franchise → Agreements → **Start from the standard draft** creates a template from this text. It is a
  draft: it still goes through *Send for legal review* and counsel's recorded approval before it can be issued
  (pilot rules unchanged).
- Every template and issued agreement has **Download Word (.docx)** and **Email…** (up to 10 addresses, Word file
  attached; compliance and operations admins). Each send is logged under `…/emails` and in the audit log.
- Business portal → Territory Partner → Agreement: partners can **Download Word (.docx)**, or **Email a copy**, either
  to their own account email or, for the owner and finance, to up to 5 addresses.
- The Word file of an issued agreement is built from the exact stored text and carries its SHA-256 fingerprint.
- Email uses the provider set under *Payment, SMS & email providers*. A provider with a custom request body must include
  `"attachments": "{{attachments}}"` to carry the file (shape: `[{ filename, content (base64), type }]`).

Nothing here is claimed to be legally enforceable; text in [square brackets] is for counsel to complete.
