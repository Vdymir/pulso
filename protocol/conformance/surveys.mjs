// Checks the survey requests an SDK sent: `{ "request": <POST /v1/surveys body>, "responses": [<POST /v1/surveys/responses body>, …] }`.
// SDK tests write it next to their batch capture as `<capture>.surveys`; check.mjs and parity.mjs call this.
import assert from "node:assert/strict";
import { contracts, schemas } from "../../apps/server/src/protocol.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The fields the generated schema declares, so a misspelled field fails instead of being ignored. */
const fieldsOf = (schema) => new Set(Object.keys(schema.properties ?? schema.oneOf?.[0]?.properties ?? {}));
const requestFields = fieldsOf(schemas.surveys);
const responseFields = fieldsOf(schemas.surveyResponse);

const onlyKnown = (body, fields, what) => {
  const unknown = Object.keys(body).filter((key) => !fields.has(key));
  assert.deepEqual(unknown, [], `${what} has fields outside the schema`);
};

export function checkSurveys(capture, name) {
  assert.ok(capture && typeof capture === "object", `${name}: the survey capture must be an object`);
  onlyKnown(capture.request, requestFields, `${name}: POST /v1/surveys`);
  const request = contracts.surveys.parse(capture.request);
  assert.ok(Array.isArray(capture.responses) && capture.responses.length > 0, `${name}: no survey responses captured`);
  const responses = capture.responses.map((raw, i) => {
    onlyKnown(raw, responseFields, `${name}: POST /v1/surveys/responses #${i}`);
    const response = contracts.surveyResponse.parse(raw);
    assert.match(response.id, UUID, `${name}: response #${i} id must be a UUID`);
    assert.equal(response.platform, request.platform, `${name}: response #${i} platform differs from the request`);
    return response;
  });
  assert.equal(new Set(responses.map((r) => r.id)).size, responses.length, `${name}: response ids must be unique`);
  for (const kind of ["shown", "dismissed", "completed"]) {
    assert.ok(
      responses.some((r) => r.kind === kind),
      `${name}: no ${kind} outcome captured`,
    );
  }
  console.log(name, "survey requests passed");
}
