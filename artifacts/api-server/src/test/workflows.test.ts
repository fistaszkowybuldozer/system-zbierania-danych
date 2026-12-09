import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import express, { type Request } from "express";
import { eq, inArray } from "drizzle-orm";
import {
  db,
  pool,
  workspacesTable,
  workspaceMembersTable,
  recordsTable,
  casesTable,
  foldersTable,
  caseLinksTable,
  organizationHistoryTable,
  objectTypesTable,
  objectTypeVersionsTable,
  recordHistoryTable,
  recordCreationIdempotencyTable,
  documentVersionsTable,
  approvalWorkflowsTable,
  approvalWorkflowVersionsTable,
  workflowTransitionsHistoryTable,
  usersTable,
  rolesTable,
} from "@workspace/db";
import router from "../routes";
import { createRequireAuth } from "../middlewares/auth";
import { FormInputError } from "../lib/object-forms";
import { verifyWorkspaceSecurity } from "../lib/workspace-security";

test("approval workflows enforce roles, conditions, approvals, concurrency, versioning and workspace isolation", async () => {
  await verifyWorkspaceSecurity();
  const suffix = randomUUID();
  const roles = await db.select().from(rolesTable);
  const users = await db
    .insert(usersTable)
    .values(
      (["administrator", "operator", "viewer"] as const).map((role, i) => ({
        id: `wf-${i}-${suffix}`,
        email: `wf-${i}-${suffix}@example.test`,
        firstName: ["Anna", "Piotr", "Ewa"][i],
        lastName: ["Admin", "Operator", "Viewer"][i],
        roleId: roles.find((r) => r.name === role)!.id,
      })),
    )
    .returning();

  const spaces = await db
    .insert(workspacesTable)
    .values([{ name: `WF A ${suffix}` }, { name: `WF B ${suffix}` }])
    .returning();
  const [spaceA, spaceB] = spaces;
  await db.insert(workspaceMembersTable).values(
    users.flatMap((u, i) =>
      spaces.map((s) => ({
        userId: u.id,
        workspaceId: s.id,
        role: (["administrator", "operator", "viewer"] as const)[i],
      })),
    ),
  );

  const app = express();
  app.use(express.json());
  app.use(
    createRequireAuth({
      readAuth: ((req: Request) => {
        const u = users.find((candidate) => candidate.id === req.get("x-test-user"));
        return u ? { userId: u.id, sessionClaims: { email: u.email } } : null;
      }) as never,
    }),
  );
  app.use("/api", router);
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err instanceof FormInputError ? 400 : 500).json({ error: (err as Error).message });
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  // user index: 0 = administrator, 1 = operator, 2 = viewer
  const req = async (path: string, method = "GET", body?: unknown, user = 0, workspace = spaceA.id) => {
    const result = await fetch(`http://127.0.0.1:${address.port}/api${path}`, {
      method,
      headers: {
        "x-test-user": users[user].id,
        "X-Workspace-Id": String(workspace),
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: result.status, data: (await result.json()) as any };
  };

  try {
    // 1. Non-admins cannot create workflows
    const deniedCreate = await req(
      "/workflows",
      "POST",
      { name: "Blocked", targetKind: "case", objectTypeId: null, active: true },
      1,
    );
    assert.equal(deniedCreate.status, 403);

    // 2. Admin creates case workflow and publishes v1
    const createdWf = await req("/workflows", "POST", {
      name: "Obieg spraw",
      targetKind: "case",
      objectTypeId: null,
      active: true,
    });
    assert.equal(createdWf.status, 201, JSON.stringify(createdWf.data));
    const wfId = createdWf.data.id;

    // Invalid definition (no initial status) is rejected
    const badVer = await req(`/workflows/${wfId}/versions`, "POST", {
      definition: {
        statuses: [{ key: "s1", label: "Start" }],
        transitions: [],
      },
    });
    assert.equal(badVer.status, 400);

    const v1Def = {
      statuses: [
        { key: "przyjeto", label: "Przyjęto", color: "#3b82f6", isInitial: true },
        { key: "weryfikacja", label: "W weryfikacji", color: "#f59e0b" },
        { key: "zatwierdzono", label: "Zatwierdzono", color: "#10b981", isFinal: true },
        { key: "odrzucono", label: "Odrzucono", color: "#ef4444" },
      ],
      transitions: [
        {
          key: "do_weryfikacji",
          label: "Przekaż do weryfikacji",
          fromStatus: "przyjeto",
          toStatus: "weryfikacja",
          allowedRoles: ["operator", "administrator"],
          kind: "standard",
          requiredFields: ["description"],
        },
        {
          key: "popraw_i_przekaz",
          label: "Ponów weryfikację",
          fromStatus: "odrzucono",
          toStatus: "weryfikacja",
          allowedRoles: ["operator", "administrator"],
          kind: "standard",
        },
        {
          key: "zatwierdz",
          label: "Zatwierdź",
          fromStatus: "weryfikacja",
          toStatus: "zatwierdzono",
          allowedRoles: ["administrator"],
          kind: "approve",
          requireAttachment: true,
        },
        {
          key: "odrzuc",
          label: "Odrzuć",
          fromStatus: "weryfikacja",
          toStatus: "odrzucono",
          allowedRoles: ["administrator"],
          kind: "reject",
          requireReason: true,
        },
      ],
    };

    const v1 = await req(`/workflows/${wfId}/versions`, "POST", { definition: v1Def });
    assert.equal(v1.status, 201, JSON.stringify(v1.data));
    assert.equal(v1.data.version, 1);
    assert.equal(v1.data.status, "draft");

    const pub1 = await req(`/workflows/${wfId}/versions/1/status`, "PUT", { status: "published" });
    assert.equal(pub1.status, 200);
    assert.equal(pub1.data.status, "published");

    // Workspace isolation: workspace B does not see workspace A's workflow
    const wfListB = await req("/workflows", "GET", undefined, 0, spaceB.id);
    assert.equal(wfListB.status, 200);
    assert.equal(wfListB.data.length, 0);

    // 3. Creating a case in workspace A automatically assigns v1 initial status
    const caseRes = await req(
      "/cases",
      "POST",
      { subject: "Sprawa testowa", description: "", notes: "", folderId: null },
      1,
    );
    assert.equal(caseRes.status, 201, JSON.stringify(caseRes.data));
    let caseObj = caseRes.data;
    assert.equal(caseObj.workflowState.statusKey, "przyjeto");
    assert.equal(caseObj.workflowState.workflowVersion, 1);

    // Case in workspace B has no workflow
    const caseB = await req(
      "/cases",
      "POST",
      { subject: "Sprawa B", description: "", notes: "", folderId: null },
      1,
      spaceB.id,
    );
    assert.equal(caseB.status, 201);
    assert.equal(caseB.data.workflowState, null);

    // Viewer sees status and 0 available transitions; direct API call is rejected with 403
    const viewerDetail = await req(`/workflows/entity/case/${caseObj.id}`, "GET", undefined, 2);
    assert.equal(viewerDetail.status, 200);
    assert.equal(viewerDetail.data.state.statusKey, "przyjeto");
    assert.equal(viewerDetail.data.availableTransitions.length, 0);

    const viewerExec = await req(
      `/workflows/entity/case/${caseObj.id}/transition`,
      "POST",
      { transitionKey: "do_weryfikacji", expectedVersion: caseObj.version },
      2,
    );
    assert.equal(viewerExec.status, 403);

    // Required field condition blocks transition when description is empty
    const missingField = await req(
      `/workflows/entity/case/${caseObj.id}/transition`,
      "POST",
      { transitionKey: "do_weryfikacji", expectedVersion: caseObj.version },
      1,
    );
    assert.equal(missingField.status, 422);
    assert.equal(missingField.data.code, "transition_conditions_unmet");
    assert.ok(missingField.data.unmetConditions.some((c: any) => c.code === "field_required" && c.field === "description"));

    // Fill description and execute transition as operator
    const updatedCase = await req(
      `/cases/${caseObj.id}`,
      "PUT",
      {
        subject: caseObj.subject,
        description: "Kompletny opis sprawy",
        notes: "",
        folderId: null,
        archived: false,
        expectedVersion: caseObj.version,
      },
      1,
    );
    assert.equal(updatedCase.status, 200);
    caseObj = updatedCase.data;

    // Invalid transition from current status (zatwierdz is from weryfikacja, not przyjeto)
    const wrongState = await req(
      `/workflows/entity/case/${caseObj.id}/transition`,
      "POST",
      { transitionKey: "zatwierdz", expectedVersion: caseObj.version },
      0,
    );
    assert.equal(wrongState.status, 400);

    // Operator submits to verification
    const toVerify = await req(
      `/workflows/entity/case/${caseObj.id}/transition`,
      "POST",
      { transitionKey: "do_weryfikacji", expectedVersion: caseObj.version },
      1,
    );
    assert.equal(toVerify.status, 200, JSON.stringify(toVerify.data));
    assert.equal(toVerify.data.state.statusKey, "weryfikacja");
    let currentVersion = toVerify.data.entityVersion;

    // Operator sees NO available transitions in weryfikacja (only admin can approve/reject)
    const opDetail = await req(`/workflows/entity/case/${caseObj.id}`, "GET", undefined, 1);
    assert.equal(opDetail.data.availableTransitions.length, 0);

    // Direct API call by operator for admin-only transition is rejected with 403
    const opApprove = await req(
      `/workflows/entity/case/${caseObj.id}/transition`,
      "POST",
      { transitionKey: "zatwierdz", expectedVersion: currentVersion },
      1,
    );
    assert.equal(opApprove.status, 403);

    // Admin tries reject without reason -> 422 reason_required
    const rejectNoReason = await req(
      `/workflows/entity/case/${caseObj.id}/transition`,
      "POST",
      { transitionKey: "odrzuc", expectedVersion: currentVersion },
      0,
    );
    assert.equal(rejectNoReason.status, 422);
    assert.ok(rejectNoReason.data.unmetConditions.some((c: any) => c.code === "reason_required"));

    // Admin tries approve without attachment -> 422 attachment_required
    const approveNoAtt = await req(
      `/workflows/entity/case/${caseObj.id}/transition`,
      "POST",
      { transitionKey: "zatwierdz", expectedVersion: currentVersion },
      0,
    );
    assert.equal(approveNoAtt.status, 422);
    assert.ok(approveNoAtt.data.unmetConditions.some((c: any) => c.code === "attachment_required"));

    // Admin rejects with reason
    const rejected = await req(
      `/workflows/entity/case/${caseObj.id}/transition`,
      "POST",
      { transitionKey: "odrzuc", expectedVersion: currentVersion, reason: "Brak załączonego protokołu." },
      0,
    );
    assert.equal(rejected.status, 200);
    assert.equal(rejected.data.state.statusKey, "odrzucono");
    assert.equal(rejected.data.state.lastReason, "Brak załączonego protokołu.");
    assert.equal(rejected.data.history[0].transitionKind, "reject");
    assert.equal(rejected.data.history[0].reason, "Brak załączonego protokołu.");
    currentVersion = rejected.data.entityVersion;

    // Concurrent transitions from odrzucono -> exactly one 200, one 409
    const [conc1, conc2] = await Promise.all([
      req(
        `/workflows/entity/case/${caseObj.id}/transition`,
        "POST",
        { transitionKey: "popraw_i_przekaz", expectedVersion: currentVersion },
        1,
      ),
      req(
        `/workflows/entity/case/${caseObj.id}/transition`,
        "POST",
        { transitionKey: "popraw_i_przekaz", expectedVersion: currentVersion },
        0,
      ),
    ]);
    assert.deepEqual([conc1.status, conc2.status].sort(), [200, 409]);
    const winner = conc1.status === 200 ? conc1.data : conc2.data;
    currentVersion = winner.entityVersion;

    // Link a record with a ready document attachment so approval succeeds
    const rec = await req(
      "/records",
      "POST",
      { title: "Protokół", content: "Treść protokołu", source: "api", tagIds: [] },
      1,
    );
    assert.equal(rec.status, 201);
    await db.insert(documentVersionsTable).values({
      id: randomUUID(),
      workspaceId: spaceA.id,
      recordId: rec.data.id,
      ownerId: users[1].id,
      attachmentId: randomUUID(),
      version: 1,
      retryKey: randomUUID(),
      fileName: "protokol.pdf",
      contentType: "application/pdf",
      size: 1024,
      sha256: "abc123",
      status: "ready",
      storageKind: "document",
      expiresAt: new Date(Date.now() + 86400_000),
    });
    const linkRes = await req(
      `/cases/${caseObj.id}/links`,
      "PUT",
      { recordId: rec.data.id, kind: "document" },
      1,
    );
    assert.equal(linkRes.status, 200);
    // Linking bumped case version by 1
    const afterLink = await req(`/workflows/entity/case/${caseObj.id}`, "GET", undefined, 0);
    currentVersion = afterLink.data.entityVersion;

    // Admin approves -> records approval author, timestamp, and approved version
    const approved = await req(
      `/workflows/entity/case/${caseObj.id}/transition`,
      "POST",
      { transitionKey: "zatwierdz", expectedVersion: currentVersion, reason: "Dokumentacja kompletna." },
      0,
    );
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    assert.equal(approved.data.state.statusKey, "zatwierdzono");
    assert.equal(approved.data.state.isFinal, true);
    assert.ok(approved.data.state.approval);
    assert.equal(approved.data.state.approval.approvedBy, users[0].id);
    assert.equal(approved.data.state.approval.approvedByName, "Anna Admin");
    assert.equal(approved.data.state.approval.approvedVersion, approved.data.entityVersion);
    assert.ok(approved.data.state.approval.approvedAt);

    // 4. Publishing v2 does NOT migrate existing case automatically
    const v2Def = {
      statuses: [
        { key: "nowy_start", label: "Nowy start", isInitial: true },
        { key: "zamknieto", label: "Zamknięto", isFinal: true },
      ],
      transitions: [
        {
          key: "zamknij",
          label: "Zamknij sprawę",
          fromStatus: "nowy_start",
          toStatus: "zamknieto",
          allowedRoles: ["administrator"],
          kind: "approve",
        },
      ],
    };
    const v2 = await req(`/workflows/${wfId}/versions`, "POST", { definition: v2Def });
    assert.equal(v2.status, 201);
    assert.equal(v2.data.version, 2);
    const pub2 = await req(`/workflows/${wfId}/versions/2/status`, "PUT", { status: "published" });
    assert.equal(pub2.status, 200);

    // Existing case is still pinned to v1 / zatwierdzono
    const existingAfterPub2 = await req(`/workflows/entity/case/${caseObj.id}`, "GET", undefined, 0);
    assert.equal(existingAfterPub2.data.state.workflowVersion, 1);
    assert.equal(existingAfterPub2.data.state.statusKey, "zatwierdzono");
    assert.equal(existingAfterPub2.data.newerPublishedVersion.version, 2);

    // New case gets v2 automatically
    const newCaseV2 = await req(
      "/cases",
      "POST",
      { subject: "Sprawa v2", description: "", notes: "", folderId: null },
      1,
    );
    assert.equal(newCaseV2.status, 201);
    assert.equal(newCaseV2.data.workflowState.workflowVersion, 2);
    assert.equal(newCaseV2.data.workflowState.statusKey, "nowy_start");

    // Operator cannot migrate existing case; admin can explicitly migrate
    const opMigrate = await req(
      `/workflows/entity/case/${caseObj.id}/migrate`,
      "POST",
      { targetVersion: 2, targetStatusKey: "zamknieto", expectedVersion: existingAfterPub2.data.entityVersion },
      1,
    );
    assert.equal(opMigrate.status, 403);

    const adminMigrate = await req(
      `/workflows/entity/case/${caseObj.id}/migrate`,
      "POST",
      {
        targetVersion: 2,
        targetStatusKey: "zamknieto",
        expectedVersion: existingAfterPub2.data.entityVersion,
        reason: "Świadome przeniesienie do v2",
      },
      0,
    );
    assert.equal(adminMigrate.status, 200, JSON.stringify(adminMigrate.data));
    assert.equal(adminMigrate.data.state.workflowVersion, 2);
    assert.equal(adminMigrate.data.state.statusKey, "zamknieto");
    assert.equal(adminMigrate.data.history[0].transitionKind, "migrated");

    // 5. Object-type workflow on records with typed required field & record_history integration
    const [objType] = await db
      .insert(objectTypesTable)
      .values({ workspaceId: spaceA.id, name: "Faktura" })
      .returning();
    await db.insert(objectTypeVersionsTable).values({
      workspaceId: spaceA.id,
      typeId: objType.id,
      version: 1,
      status: "published",
      definition: {
        fields: [
          { key: "numer", label: "Numer faktury", kind: "text", required: false },
        ],
        recordTemplate: "",
        caseTemplate: "",
      },
    });
    const recWf = await req("/workflows", "POST", {
      name: "Akceptacja faktur",
      targetKind: "object_type",
      objectTypeId: objType.id,
      active: true,
    });
    assert.equal(recWf.status, 201);
    await req(`/workflows/${recWf.data.id}/versions`, "POST", {
      definition: {
        statuses: [
          { key: "nowa", label: "Nowa", isInitial: true },
          { key: "zatwierdzona", label: "Zatwierdzona", isFinal: true },
        ],
        transitions: [
          {
            key: "akceptuj",
            label: "Akceptuj fakturę",
            fromStatus: "nowa",
            toStatus: "zatwierdzona",
            allowedRoles: ["administrator"],
            kind: "approve",
            requiredFields: ["numer"],
          },
        ],
      },
    });
    await req(`/workflows/${recWf.data.id}/versions/1/status`, "PUT", { status: "published" });

    const typedRec = await req(
      "/records",
      "POST",
      {
        title: "Faktura 1",
        content: "Opis",
        source: "api",
        tagIds: [],
        typedObject: { typeId: objType.id, schemaVersion: 1, values: { numer: "" } },
      },
      1,
    );
    assert.equal(typedRec.status, 201);
    assert.equal(typedRec.data.workflowState.statusKey, "nowa");

    // Missing typed field 'numer' blocks approval
    const blockedRec = await req(
      `/workflows/entity/record/${typedRec.data.id}/transition`,
      "POST",
      { transitionKey: "akceptuj", expectedVersion: typedRec.data.version },
      0,
    );
    assert.equal(blockedRec.status, 422);
    assert.ok(blockedRec.data.unmetConditions.some((c: any) => c.field === "numer"));

    // Update record with 'numer' filled, then approve
    const updatedRec = await req(
      `/records/${typedRec.data.id}`,
      "PUT",
      {
        expectedVersion: typedRec.data.version,
        typedObject: { typeId: objType.id, schemaVersion: 1, values: { numer: "FV/2026/01" } },
      },
      1,
    );
    assert.equal(updatedRec.status, 200);

    const approvedRec = await req(
      `/workflows/entity/record/${typedRec.data.id}/transition`,
      "POST",
      { transitionKey: "akceptuj", expectedVersion: updatedRec.data.version },
      0,
    );
    assert.equal(approvedRec.status, 200);
    assert.equal(approvedRec.data.state.statusKey, "zatwierdzona");
    assert.equal(approvedRec.data.state.approval.approvedVersion, approvedRec.data.entityVersion);

    // Record history includes workflowTransition
    const recHistory = await req(`/records/${typedRec.data.id}/history`, "GET", undefined, 0);
    assert.equal(recHistory.status, 200);
    assert.ok(recHistory.data.entries.some((e: any) => e.changes?.workflowTransition?.toStatus === "Zatwierdzona"));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const ids = spaces.map((s) => s.id);
    await db.delete(casesTable).where(inArray(casesTable.workspaceId, ids));
    await db.update(foldersTable).set({ parentId: null }).where(inArray(foldersTable.workspaceId, ids));
    for (const table of [
      workflowTransitionsHistoryTable,
      approvalWorkflowVersionsTable,
      approvalWorkflowsTable,
      documentVersionsTable,
      foldersTable,
      organizationHistoryTable,
      recordHistoryTable,
      recordCreationIdempotencyTable,
      recordsTable,
      objectTypeVersionsTable,
      objectTypesTable,
      workspaceMembersTable,
    ]) {
      await db.delete(table).where(inArray(table.workspaceId, ids));
    }
    await db.delete(workspacesTable).where(inArray(workspacesTable.id, ids));
    await db.delete(usersTable).where(inArray(usersTable.id, users.map((u) => u.id)));
    await pool.end();
  }
});
