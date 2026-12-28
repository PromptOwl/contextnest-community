import { describe, it, expect } from "vitest";
import { resolveEditorAccess, type EditorAccessInput } from "./editor-access";

const base: EditorAccessInput = {
  isNew: false,
  isOwner: false,
  isAdmin: false,
  permission: "read",
  nestStewards: [],
  nodeRoles: [],
  grant: null,
};

const access = (over: Partial<EditorAccessInput> = {}) =>
  resolveEditorAccess({ ...base, ...over });

describe("resolveEditorAccess", () => {
  it("gives a read collaborator and a public reader the view-only surface", () => {
    const a = access();
    expect(a.isViewOnly).toBe(true);
    expect(a.canEditContent).toBe(false);
  });

  it("withholds authoring from a reviewer or viewer steward who can write the nest", () => {
    // The tag input, type picker and editor surface all hang off canEditContent:
    // a reviewer approves and comments here, they never author.
    for (const role of ["reviewer", "viewer"]) {
      const a = access({ permission: "write", nodeRoles: [role] });
      expect(a.isViewOnly).toBe(false); // still sees approve/comment affordances
      expect(a.isReviewerOnly).toBe(true);
      expect(a.canEditContent).toBe(false);
    }
  });

  it("keeps authoring open for a steward who is both editor and reviewer", () => {
    const a = access({ permission: "write", nodeRoles: ["editor", "reviewer"] });
    expect(a.isReviewerOnly).toBe(false);
    expect(a.canEditContent).toBe(true);
  });

  it("treats an admin steward row as above reviewer, not as reviewer-only", () => {
    const a = access({ nodeRoles: ["admin"] });
    expect(a.hasAdminApprove).toBe(true);
    expect(a.isReviewerOnly).toBe(false);
    expect(a.canEditContent).toBe(true);
  });

  it("lets a node-scoped editor steward edit a nest they only read", () => {
    // Stewardship resolves document → tag → nest, so this row is the whole
    // permission — nest-level access stays 'read'.
    const a = access({ nodeRoles: ["editor"] });
    expect(a.isViewOnly).toBe(false);
    expect(a.canEditContent).toBe(true);
  });

  it("separates a write share grant from a read one", () => {
    expect(access({ grant: "write" }).canEditContent).toBe(true);
    expect(access({ grant: "read" }).isViewOnly).toBe(true);
  });

  it("stays view-only until the nest permission has loaded", () => {
    // permission is null on first render; keying off permission === 'read'
    // flashed the authoring UI at people the server would 403.
    expect(access({ permission: null }).isViewOnly).toBe(true);
    expect(access({ permission: "none" }).isViewOnly).toBe(true);
    expect(access({ permission: null, isOwner: true }).isViewOnly).toBe(false);
  });

  it("gates a new document on nest-wide authoring, ignoring per-node rows", () => {
    // There is no node yet, so a node-scoped row cannot apply.
    expect(access({ isNew: true, nodeRoles: ["editor"] }).isViewOnly).toBe(true);
    expect(
      access({
        isNew: true,
        nestStewards: [{ role: "editor", scope: "nest" }],
      }).isViewOnly,
    ).toBe(false);
    expect(access({ isNew: true, permission: "write" }).canAuthorNew).toBe(true);
  });

  it("forces view-only on an archived nest regardless of role", () => {
    // Mirrors deriveNestCaps' early return in lib/nest-caps: an owner or
    // admin caretaker reopening an archived nest still can't save.
    expect(
      access({ isOwner: true, permission: "owner", isArchived: true }).isViewOnly,
    ).toBe(true);
    expect(
      access({ isAdmin: true, permission: "admin", isArchived: true }).isViewOnly,
    ).toBe(true);
    expect(
      access({
        isNew: true,
        permission: "write",
        isArchived: true,
      }).isViewOnly,
    ).toBe(true);
    expect(
      access({
        nodeRoles: ["editor", "reviewer"],
        permission: "write",
        isArchived: true,
      }).canEditContent,
    ).toBe(false);
  });

  describe("canComment", () => {
    it("allows a read collaborator (member) to comment even though they are view-only", () => {
      const a = access({ permission: "read", isMember: true });
      expect(a.isViewOnly).toBe(true);
      expect(a.canComment).toBe(true);
    });

    it("allows reviewer and viewer stewards to comment at read tier", () => {
      for (const role of ["reviewer", "viewer"]) {
        const nodeScoped = access({ permission: "read", nodeRoles: [role], isMember: false });
        expect(nodeScoped.isViewOnly).toBe(true);
        expect(nodeScoped.canComment).toBe(true);

        const nestScoped = access({
          permission: "read",
          nestStewards: [{ role, scope: "nest" }],
          isMember: true,
        });
        expect(nestScoped.isViewOnly).toBe(true);
        expect(nestScoped.canComment).toBe(true);
      }
    });

    it("allows share grantees (read or write) to comment even without nest membership", () => {
      expect(access({ permission: "read", isMember: false, grant: "read" }).canComment).toBe(true);
      expect(access({ permission: "read", isMember: false, grant: "write" }).canComment).toBe(true);
    });

    it("allows owners, admins (including override-only), and writers to comment", () => {
      expect(access({ isOwner: true, permission: "owner", isMember: true }).canComment).toBe(true);
      expect(access({ isAdmin: true, permission: "admin", isMember: false }).canComment).toBe(true);
      expect(access({ permission: "admin", isMember: false }).canComment).toBe(true);
      expect(access({ permission: "write", isMember: true }).canComment).toBe(true);
    });

    it("blocks visibility-only readers on public or org nests from commenting", () => {
      const a = access({ permission: "read", isMember: false });
      expect(a.isViewOnly).toBe(true);
      expect(a.canComment).toBe(false);
    });

    it("stays closed until permission/membership loads and for no access", () => {
      expect(access({ permission: null }).canComment).toBe(false);
      expect(access({ permission: "none", isMember: false }).canComment).toBe(false);
    });

    it("blocks commenting on an archived nest regardless of role", () => {
      expect(access({ isOwner: true, permission: "owner", isMember: true, isArchived: true }).canComment).toBe(false);
      expect(access({ permission: "read", isMember: true, isArchived: true }).canComment).toBe(false);
      expect(access({ permission: "read", grant: "read", isArchived: true }).canComment).toBe(false);
    });
  });
});
