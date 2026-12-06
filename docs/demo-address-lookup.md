# KAN-9 synthetic address lookup

`GET /api/demo/address-lookup?q=Regency` returns `{matches:[{id,address,postcode}],truncated:false}`.
The anonymous route is available only with the dedicated local investor-demo settings accepted by `assertDemoTarget`, and is disabled in production. The normal investor demo launcher supplies these settings.

The service projects only address fields from the 1,000 Brighton synthetic fixture rows, plus two synthetic sibling flats at 10 Demo Crescent (BN1 1ZZ). IDs use `demo-brighton:<fixture id>` and `demo-brighton:sibling-flat-1` / `demo-brighton:sibling-flat-2`. These are selection keys, never property IDs, proof of residence, consent or access grants. No database or external lookup occurs.

Queries are case-insensitive word prefixes (including house numbers), or compact postcode prefixes. `BN12FG`, `bn1 2fg`, `12 Regency` and `Flat 1 10 Demo Crescent` are supported. Fewer than three alphanumeric characters return an empty result; non-string queries and queries over 160 characters return 400. Results preserve fixture order, with a maximum of 20 and an honest `truncated` flag. No owner, email, plan, document or property-type fields are returned.
