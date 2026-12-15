# Existing shipping-copy authorization foundation

This release adds no public ticket issuer and no execution tool to chat or Live voice. Their shipping function remains read-only. This is the server foundation for a later explicit existing-label or packing-slip action, with no new postage capability.

The private authorization factory requires the exact original non-test chat UUID, selected active actor, matching context and original unexpired server session. It stores a unique immutable binding and audit before exposing a ticket. Fields bind the order, primary parcel, requested and canonical printer, station attribution and document kind. A status-only renewal needs an existing authorization and never creates one. Authorization does not extend on replay.

Ninety-second HMAC tickets use a separate domain with the existing SESSION_SECRET. Pack verifies them only through fixed HTTPS Team introspection, which rechecks original session, active actor, exact source and stored binding. No credentials are copied between apps, no arbitrary callback URL is accepted, and bearer tickets never belong in query strings or logs. First dispatch expires after two minutes; status tickets can inspect existing records later while the original selected-profile session remains valid.

Pack uses its existing fulfillment_requests table with a copy-only marker. The sole insert owner atomically claims dispatch; it never reclaims stale work or automatically resumes a print. Repeated submissions return stored queued/unknown/pending outcomes before fresh printer/source reads. Legacy public fulfillment status hides these marked requests. Queue acceptance is not physical output.

The future caller must establish an explicit current print request before calling the private factory; token grounding or a lookup alone does not authorize execution. Do not enable this globally in assist: Live delegates to the same assist method and remains a read-only pilot. Keep synthetic/test modes outside real dispatch. Actor/station values identify selected profiles and caller attribution, not a verified human or physical device. Name selection remains the owner's approved sign-in policy.

Rollback application commits through normal Git deployment. Preserve the additive authorization table, audits, originals and Pack request rows. Do not delete them or resend an uncertain request.
