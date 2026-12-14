import { expect, it } from "vitest";
import { mountNameFromFolder, uniqueMountName } from "@/hooks/useWorkspaceMounts";

/**
 * A mount is named after the folder it points at. The name is the only part
 * the model ever sees, so it has to read as the folder's own name — a Chinese
 * folder keeps its Chinese name, and only what cannot be a path segment at
 * all is folded away.
 */
it("names a mount after the folder it points at", () => {
  expect(mountNameFromFolder("阿尔法开发板资料")).toBe("阿尔法开发板资料");
  expect(mountNameFromFolder("资料-2024")).toBe("资料-2024");
  expect(mountNameFromFolder("Course Materials")).toBe("Course-Materials");
  expect(mountNameFromFolder("  项目 A  ")).toBe("项目-A");
  expect(mountNameFromFolder("📁 folder")).toBe("folder");
  // A name that carries nothing usable at all falls back.
  expect(mountNameFromFolder("🎉")).toBe("folder");
});

it("keeps every mount name of a workspace apart", () => {
  expect(uniqueMountName("materials", ["materials"])).toBe("materials-2");
  expect(uniqueMountName("资料", ["资料"])).toBe("资料-2");
  expect(uniqueMountName("资料", ["其他"])).toBe("资料");
});
