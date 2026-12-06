import { beforeEach, expect, it, vi } from "vitest";
import { updateSessionOrganization } from "@/lib/session-api";

const fixture = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("@/lib/api", () => ({
  apiUrl: (path: string) => path,
  apiFetch: (...args: unknown[]) => fixture.fetch(...args),
}));

beforeEach(() => {
  fixture.fetch.mockReset();
});

it("surfaces the server's reason when a conversation cannot be moved", async () => {
  fixture.fetch.mockResolvedValue(
    new Response(
      JSON.stringify({
        detail:
          "The destination workspace already holds records for this conversation. Move the complete workspace from Settings → Data migration instead.",
      }),
      { status: 409, headers: { "Content-Type": "application/json" } },
    ),
  );

  await expect(
    updateSessionOrganization("session-1", { workspace_id: "workspace-b" }, "workspace-a"),
  ).rejects.toThrow(
    "The destination workspace already holds records for this conversation. Move the complete workspace from Settings → Data migration instead.",
  );
});

it("falls back to the status line when the failure carries no detail", async () => {
  fixture.fetch.mockResolvedValue(new Response("boom", { status: 409 }));

  await expect(
    updateSessionOrganization("session-1", { workspace_id: "workspace-b" }, "workspace-a"),
  ).rejects.toThrow("Request failed: 409");
});
