'use strict';
// The names that mark a credential, in one place (1.11.58): the flow secret scan (lib/component.js) and the
// plain-secret setting rule (lib/setting.js) read the same words. Moved here unchanged from component.js.

// "token" but not "tokens": some live flows send max_tokens / max_completion_tokens (a count) in their request
// bodies, the only false positives when this scan ran over every unmanaged flow in Donor App Dev and the Donor
// App (10/7, 60 + 82 flows, locations only). Settings: across all five apps on 12/21/26, exactly three
// non-Secret settings match, all three real secrets (sbrm_SecretId, sbrm_AIPaymentsOCRAPIKey,
// sbrm_AIPaymentsAIEndpointAPIKey, Donor App and Donor App Dev), so no false positive.
const SECRET_NAME = /secret|password|passwd|api.?key|apikey|token(?!s)|client.?secret|connection.?string|subscription.?key|access.?key|private.?key|credential/i;
// Inside an `authentication` object: Basic password, Raw value, ClientCertificate pfx/password,
// ActiveDirectoryOAuth secret (round 4: Raw auth keeps its secret in `value`).
const AUTH_SECRET_KEY = /secret|password|passwd|pfx|key|token|^value$/i;
const SECRET_HEADER = /authorization|api.?key|secret|token|password|subscription.?key|functions.?key|cookie|^x-.*key$/i;
// Query-string names that carry a credential in a URI or a form body (round 4).
const SECRET_QUERY = /^(key|code|sig|token|apikey|api_key|api-key|access_token|client_secret|secret|password|subscription-key)$/i;

module.exports = { SECRET_NAME, AUTH_SECRET_KEY, SECRET_HEADER, SECRET_QUERY };
