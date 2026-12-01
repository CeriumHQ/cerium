import { describe, expect, it } from "@effect/vitest";

import {
  childPath,
  crumbsOf,
  filterFolders,
  homeRelative,
  looksLikePath,
  parentOf,
} from "../src/features/composer/folderPaths.ts";

describe("folder paths", () => {
  it("joins a name to a folder or a root", () => {
    expect(childPath("/", "Users", "/")).toBe("/Users");
    expect(childPath("/Users", "me", "/")).toBe("/Users/me");
    expect(childPath("C:\\", "Users", "\\")).toBe("C:\\Users");
  });

  it("breaks a path into crumbs from its root", () => {
    expect(crumbsOf("/", "/")).toEqual([{ name: "/", path: "/" }]);
    expect(crumbsOf("/Users/me", "/")).toEqual([
      { name: "/", path: "/" },
      { name: "Users", path: "/Users" },
      { name: "me", path: "/Users/me" },
    ]);
    expect(crumbsOf("C:\\Users", "\\")).toEqual([
      { name: "C:", path: "C:\\" },
      { name: "Users", path: "C:\\Users" },
    ]);
    expect(crumbsOf("\\\\server\\share\\code", "\\").map((crumb) => crumb.path)).toEqual([
      "\\\\server\\share\\",
      "\\\\server\\share\\code",
    ]);
  });

  it("tells a typed path from a folder's name", () => {
    for (const text of ["/usr", "~", "~/code", "C:\\", "d:", "\\\\server"])
      expect(looksLikePath(text)).toBe(true);
    for (const text of ["code", "", "my ~ folder"]) expect(looksLikePath(text)).toBe(false);
  });

  it("writes home as ~", () => {
    expect(homeRelative("/Users/me", "/Users/me", "/")).toBe("~");
    expect(homeRelative("/Users/me/code", "/Users/me", "/")).toBe("~/code");
    expect(homeRelative("/Users/meow", "/Users/me", "/")).toBe("/Users/meow");
  });

  it("finds folders starting with the words first", () => {
    const folders = [{ name: "my-app" }, { name: "Apps" }, { name: "docs" }];
    expect(filterFolders(folders, "app").map((folder) => folder.name)).toEqual(["Apps", "my-app"]);
    expect(filterFolders(folders, " ")).toBe(folders);
  });

  it("finds the folder holding a project", () => {
    expect(parentOf("/Users/me/code/app")).toBe("/Users/me/code");
    expect(parentOf("/app")).toBe("/");
    expect(parentOf("C:\\code\\app")).toBe("C:\\code");
    expect(parentOf("C:\\app")).toBe("C:\\");
  });
});
