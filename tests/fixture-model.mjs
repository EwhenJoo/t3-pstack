function reply(agent, model) {
  if (agent === "claude") return [
    { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model, content: [], usage: { input_tokens: 1, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "OK" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
    { type: "message_stop" },
  ];
  if (agent === "agy") return [{ candidates: [{ content: { role: "model", parts: [{ text: "OK" }] }, finishReason: "STOP" }] }];
  const item = { type: "message", id: "msg_1", status: "completed", role: "assistant", content: [{ type: "output_text", text: "OK", annotations: [] }] };
  return [
    { type: "response.created", response: { id: "resp_1" } },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: { id: "resp_1", status: "completed", output: [item] } },
  ];
}

export function fixtureModel(agent, requests) {
  return Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const body = await req.json();
      requests.push(body);
      const data = reply(agent, body.model).map((e) => (e.type ? "event: " + e.type + "\n" : "") + "data: " + JSON.stringify(e) + "\n\n");
      return new Response(data.join(""), { headers: { "content-type": "text/event-stream" } });
    },
  });
}

export function codexModel(port) {
  return ["-c", 'model_provider="fixture"', "-c", 'model_providers.fixture.name="Fixture"',
    "-c", 'model_providers.fixture.base_url="http://127.0.0.1:' + port + '/v1"', "-c", 'model_providers.fixture.wire_api="responses"', "-c", 'model="gpt-5.4"'];
}
