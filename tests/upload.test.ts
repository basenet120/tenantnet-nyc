import { NextRequest } from "next/server";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as upload } from "@/app/api/upload/route";
import { uploadedImageUrl } from "@/lib/uploads";
import { createAdmin, createBuilding, createUnit } from "./helpers/factories";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";

// Nothing is sent to Vercel Blob: `put` answers the way the store would.
const put = vi.hoisted(() => vi.fn());
vi.mock("@vercel/blob", () => ({ put }));

const STORE = "https://teststore123.public.blob.vercel-storage.com";

async function uploadRequest(name = "photo.png") {
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#c45d3e" } }).png().toBuffer();
  const form = new FormData();
  form.append("file", new File([new Uint8Array(png)], name, { type: "image/png" }));
  return new NextRequest("http://localhost:3000/api/upload", { method: "POST", body: form });
}

beforeEach(() => {
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", "vercel_blob_rw_TestStore123_notarealsecret");
  put.mockImplementation(async (pathname: string) => ({ url: `${STORE}/${pathname}` }));
});

describe("POST /api/upload", () => {
  it("is refused without a session", async () => {
    const response = await upload(await uploadRequest());

    expect(response.status).toBe(401);
    expect(put).not.toHaveBeenCalled();
  });

  it("refuses a body that is not a form with a file in it", async () => {
    await signInAsUnit(await createUnit((await createBuilding()).id));
    const json = new NextRequest("http://localhost:3000/api/upload", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ file: "photo.png" }),
    });

    expect((await upload(json)).status).toBe(400);
    expect((await upload(new NextRequest("http://localhost:3000/api/upload", { method: "POST" }))).status).toBe(400);
    expect(put).not.toHaveBeenCalled();
  });

  it("stores the image under uploads/ at an address nobody can guess, which a post then accepts", async () => {
    await signInAsUnit(await createUnit((await createBuilding()).id));

    const response = await upload(await uploadRequest());

    expect(response.status).toBe(200);
    const [pathname, , options] = put.mock.calls[0];
    expect(pathname).toMatch(/^uploads\/\d+-photo\.jpg$/);
    // Without the random suffix the address is the upload time and the file's own name.
    expect(options).toMatchObject({ access: "public", contentType: "image/jpeg", addRandomSuffix: true });
    const { url } = await response.json();
    expect(uploadedImageUrl(url)).toBe(url);
  });

  it.each(["../../elsewhere/photo.png", "a/b\\c.png", "..png", "%2e%2e%2fphoto.png", "name with spaces & <tags>.png"])(
    "does not let a file named %s choose where it is stored",
    async (name) => {
      await signInAsUnit(await createUnit((await createBuilding()).id));

      const response = await upload(await uploadRequest(name));

      expect(response.status).toBe(200);
      expect(put.mock.calls[0][0]).toMatch(/^uploads\/\d+-[A-Za-z0-9_-]+\.jpg$/);
    },
  );

  it("takes 30 uploads from one caller in ten minutes, then asks them to wait", async () => {
    const building = await createBuilding();
    await signInAsUnit(await createUnit(building.id));
    for (let n = 0; n < 30; n++) {
      expect((await upload(await uploadRequest())).status).toBe(200);
    }

    const blocked = await upload(await uploadRequest());

    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(put).toHaveBeenCalledTimes(30);

    // The limit follows the caller, not the address: the next person is not held up.
    await signInAsAdmin(await createAdmin("tenant_rep", building.id));
    expect((await upload(await uploadRequest())).status).toBe(200);
  });
});
