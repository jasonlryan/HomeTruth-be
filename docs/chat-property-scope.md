# Ask conversation scope (KAN-30)

Apply `20261203220000-add-chat-property-scope.js` before serving this API version.
It adds nullable `property_id` and `evidence_scope` columns without backfilling
historical ownership. Older clients may omit both; the server owns these values.
Rolling back removes scope metadata, so stop this API version before rollback.

Recognised personal home questions reuse the current user's stored conversation
scope, auto-select one currently authorised home, or return
`actions: [{actionId: 'select_chat_home'}]` and
`homeContext: {status: 'property_required' | 'property_missing', properties:
[{id, label}], chatHistoryId}`. No private retrieval runs before resolution.
Continue the original question with `homeContext: {chatHistoryId}`, the same
`userMessage`, and the chosen `propertyId`. `conversation_id` is optional, but
must match if supplied. The continuation updates one original turn; retries
recheck access and update that turn again. Reopening the unresolved action
without a property refreshes eligible choices. A resolved response includes
`propertyId` and uses the normal chat response shape.

Survey and appliance actions retain their existing contracts. General document
chat remains available through the explicitly selected document endpoint.
Unscoped ordinary Ask no longer searches every uploaded document across homes.
The bounded home-intent classifier recognises personal home, property, roof,
boiler, washer, appliance, heating, electrical, wall, window, drain and garden
questions; other wording may require explicit home context. This is not a claim
of unrestricted natural-language home identification.

Raw signed-in questions never go to web search. Search uses fixed public UK
homebuying topic strings when enabled; private/scoped and unrecognised topics
do not use web search. Deterministic survey handling bypasses generic AI,
embeddings and web search. Generic Ask still uses its configured embedding and
answer-model providers with currently authorised evidence; those providers are
distinct from web search and are not claimed to run locally.

Private generated responses have no durable verified document provenance and
are not replayed into later model prompts or restored as current evidence.
History replaces them with a request to check current evidence; source actions
revalidate their records. Newly recorded public responses carry a server-owned
public marker and retain history continuity. Legacy unscoped generated replies
are ambiguous and are not assigned to a guessed home. Revoked-home rows are
redacted individually while pagination/counts and other accessible rows remain.
List previews show text only for newly verified public turns.
