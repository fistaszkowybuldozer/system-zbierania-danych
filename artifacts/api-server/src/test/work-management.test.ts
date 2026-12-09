import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import express, { type Request } from "express";
import { eq, inArray } from "drizzle-orm";
import {
  db,
  casesTable,
  recordHistoryTable,
  recordsTable,
  rolesTable,
  usersTable,
  workRemindersTable,
  workspaceAccessRulesTable,
  workspaceMembersTable,
  workspacesTable,
} from "@workspace/db";
import { isValidIanaTimeZone, computeDeadlineStatus } from "../lib/work-management";
import { processWorkReminders } from "../lib/work-reminders";
import router from "../routes";
import { createRequireAuth } from "../middlewares/auth";

test("work ownership, deadlines, workload access, and reminders stay correct", async () => {
  const suffix = randomUUID();
  const adminId = `work-admin-${suffix}`;
  const operatorId = `work-operator-${suffix}`;
  const viewerId = `work-viewer-${suffix}`;
  const userIds = [adminId, operatorId, viewerId];
  const roleRows = await db.select().from(rolesTable);
  const adminRole = roleRows.find((r) => r.name === "administrator");
  const operatorRole = roleRows.find((r) => r.name === "operator");
  const viewerRole = roleRows.find((r) => r.name === "viewer");
  assert.ok(adminRole && operatorRole && viewerRole);
  await db.insert(usersTable).values([
    { id: adminId, email: `${adminId}@example.test`, roleId: adminRole.id },
    { id: operatorId, email: `${operatorId}@example.test`, roleId: operatorRole.id },
    { id: viewerId, email: `${viewerId}@example.test`, roleId: viewerRole.id },
  ]);
  const [space] = await db.insert(workspacesTable).values({ name: `Work-${suffix}` }).returning();
  assert.ok(space);
  await db.insert(workspaceMembersTable).values([
    { userId: adminId, workspaceId: space.id, role: "administrator" },
    { userId: operatorId, workspaceId: space.id, role: "operator" },
    { userId: viewerId, workspaceId: space.id, role: "viewer" },
  ]);

  const app = express();
  app.use(express.json());
  app.use(createRequireAuth({
    readAuth: ((req: Request) => {
      const id = req.get("x-work-test-user");
      if (!id || !userIds.includes(id)) return null;
      return { userId: id, sessionClaims: { email: `${id}@example.test` } };
    }) as never,
  }));
  app.use("/api", router);
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(500).json({
      error: String((error as Error)?.message ?? error),
      cause: String((error as Error)?.cause ?? ""),
    });
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const request = async (userId: string, path: string, method = "GET", body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/api${path}`, {
      method,
      headers: {
        "x-work-test-user": userId,
        "X-Workspace-Id": String(space.id),
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() as any };
  };

  const dueSoon = new Date(Date.now() + 60 * 60 * 1000);
  const dueSoonIso = dueSoon.toISOString();
  let recordIds: number[] = [];
  let caseIds: number[] = [];
  let accessRuleIds: number[] = [];

  try {
    assert.equal(isValidIanaTimeZone("Europe/Warsaw"), true);
    assert.equal(isValidIanaTimeZone("Not/A_Zone"), false);
    assert.equal(
      computeDeadlineStatus(new Date(Date.now() - 1000), true),
      "closed",
      "closed records and cases must never be overdue",
    );

    const invalidAssignee = await request(adminId, "/records", "POST", {
      title: "Viewer cannot own work",
      content: "A viewer is not eligible for assignment.",
      assigneeId: viewerId,
    });
    assert.equal(invalidAssignee.status, 400);

    const recordResponse = await request(adminId, "/records", "POST", {
      title: `Reminder record ${suffix}`,
      content: "Record work item",
      source: "api",
      assigneeId: operatorId,
      dueAt: dueSoonIso,
      dueTimezone: "Europe/Warsaw",
      priority: "urgent",
    });
    assert.equal(recordResponse.status, 201, JSON.stringify(recordResponse.data));
    recordIds.push(recordResponse.data.id);
    assert.equal(recordResponse.data.dueTimezone, "Europe/Warsaw");
    assert.equal(recordResponse.data.priority, "urgent");
    assert.equal(recordResponse.data.assigneeId, operatorId);
    assert.equal(recordResponse.data.deadlineStatus, "due_soon");

    const caseResponse = await request(adminId, "/cases", "POST", {
      subject: `Reminder case ${suffix}`,
      description: "",
      notes: "",
      folderId: null,
      assigneeId: operatorId,
      dueAt: dueSoonIso,
      dueTimezone: "Europe/Warsaw",
      priority: "high",
    });
    assert.equal(caseResponse.status, 201, JSON.stringify(caseResponse.data));
    const caseId = caseResponse.data.id as number;
    caseIds.push(caseId);
    assert.equal(caseResponse.data.dueTimezone, "Europe/Warsaw");
    assert.equal(caseResponse.data.priority, "high");

    const eligibleMembers = await request(operatorId, `/work/members?recordId=${recordIds[0]}`);
    assert.equal(eligibleMembers.status, 200);
    assert.ok(eligibleMembers.data.some((m: { userId: string }) => m.userId === operatorId));
    assert.equal((await request(operatorId, "/work/workload")).status, 200);
    assert.equal((await request(viewerId, "/work/workload")).status, 403);

    const myTasks = await request(operatorId, "/work/my-tasks");
    assert.equal(myTasks.status, 200, JSON.stringify(myTasks.data));
    assert.ok(myTasks.data.items.some((item: { entityType: string; entityId: number }) =>
      item.entityType === "record" && item.entityId === recordIds[0]));
    assert.ok(myTasks.data.items.some((item: { entityType: string; entityId: number }) =>
      item.entityType === "case" && item.entityId === caseId));
    assert.ok(myTasks.data.summary.dueSoon >= 2);

    // A second, private record proves the coordinator aggregate honors actual RLS
    // and access rules rather than counting every workspace row.
    const privateRecord = await request(adminId, "/records", "POST", {
      title: `Restricted reminder record ${suffix}`,
      content: "Must not appear in operator workload.",
      source: "api",
      assigneeId: operatorId,
      dueAt: dueSoonIso,
      dueTimezone: "UTC",
      priority: "normal",
    });
    assert.equal(privateRecord.status, 201, JSON.stringify(privateRecord.data));
    recordIds.push(privateRecord.data.id);
    const denyRule = await request(adminId, `/workspaces/${space.id}/access-rules`, "POST", {
      name: `Hide record ${suffix}`,
      targetType: "record",
      targetId: privateRecord.data.id,
      recordIds: [],
      grants: [],
    });
    assert.equal(denyRule.status, 201, JSON.stringify(denyRule.data));
    accessRuleIds.push(denyRule.data.id);
    const workload = await request(operatorId, "/work/workload");
    assert.equal(workload.status, 200, JSON.stringify(workload.data));
    assert.equal(
      workload.data.byAssignee.reduce((sum: number, row: { totalOpen: number }) => sum + row.totalOpen, 0),
      2,
      "only the operator-visible assigned record and case should be counted",
    );
    const operatorBucket = workload.data.byAssignee.find(
      (row: { assigneeId: string | null }) => row.assigneeId === operatorId,
    );
    assert.ok(operatorBucket?.byStatus.length > 0, "coordinator workload is grouped by workflow status");

    const disabledReminders = await request(operatorId, "/notifications/preferences", "PATCH", {
      dueSoon: false,
      overdue: false,
    });
    assert.equal(disabledReminders.status, 200, JSON.stringify(disabledReminders.data));

    const firstReminderRun = await processWorkReminders({
      now: new Date(),
      dispatchPush: false,
      workspaceId: space.id,
    });
    assert.equal(firstReminderRun.createdReminders, 0, "disabled reminder preferences must suppress matching rules");
    const enabledReminders = await request(operatorId, "/notifications/preferences", "PATCH", {
      dueSoon: true,
      overdue: true,
      reminderLeadHours: 24,
    });
    assert.equal(enabledReminders.status, 200, JSON.stringify(enabledReminders.data));
    const enabledReminderRun = await processWorkReminders({
      now: new Date(),
      dispatchPush: false,
      workspaceId: space.id,
    });
    assert.ok(enabledReminderRun.createdReminders >= 2);
    const operatorFeed = await request(operatorId, "/notifications");
    assert.ok(operatorFeed.data.reminders.some(
      (reminder: { entityType: string; entityId: number; ruleKey: string }) =>
        reminder.entityType === "record" &&
        reminder.entityId === recordIds[0] &&
        reminder.ruleKey === "due_soon",
    ));
    const viewerFeed = await request(viewerId, "/notifications");
    assert.equal(viewerFeed.data.reminders.length, 0, "reminders are visible only to their recipient");
    const restartReminderRun = await processWorkReminders({
      now: new Date(),
      dispatchPush: false,
      workspaceId: space.id,
    });
    assert.equal(restartReminderRun.createdReminders, 0, "a worker restart must not duplicate the same reminder rule");

    const reminderRowsBeforeChange = await db
      .select()
      .from(workRemindersTable)
      .where(eq(workRemindersTable.workspaceId, space.id));
    assert.ok(reminderRowsBeforeChange.some((r) => r.entityId === caseId && r.ruleKey === "due_soon"));

    const updatedDueAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    const changedRecord = await request(adminId, `/records/${recordIds[0]}`, "PUT", {
      expectedVersion: recordResponse.data.version,
      title: recordResponse.data.title,
      content: recordResponse.data.content,
      assigneeId: operatorId,
      dueAt: updatedDueAt,
      dueTimezone: "UTC",
      priority: "urgent",
    });
    assert.equal(changedRecord.status, 200, JSON.stringify(changedRecord.data));
    assert.equal(changedRecord.data.dueTimezone, "UTC");
    assert.equal(new Date(changedRecord.data.dueAt).toISOString(), updatedDueAt);
    const changedReminderRun = await processWorkReminders({
      now: new Date(),
      dispatchPush: false,
      workspaceId: space.id,
    });
    assert.ok(
      changedReminderRun.createdReminders >= 1,
      `changing the deadline arms a new deduplicated reminder (${JSON.stringify(changedReminderRun)})`,
    );

    const overdueCase = await request(adminId, "/cases", "POST", {
      subject: `Close before overdue ${suffix}`,
      description: "",
      notes: "",
      folderId: null,
      assigneeId: operatorId,
      dueAt: new Date(Date.now() - 60_000).toISOString(),
      dueTimezone: "Europe/Warsaw",
      priority: "normal",
    });
    assert.equal(overdueCase.status, 201, JSON.stringify(overdueCase.data));
    caseIds.push(overdueCase.data.id);
    assert.equal(overdueCase.data.deadlineStatus, "overdue");
    const closedCase = await request(adminId, `/cases/${overdueCase.data.id}`, "PUT", {
      subject: overdueCase.data.subject,
      description: overdueCase.data.description,
      notes: overdueCase.data.notes,
      folderId: null,
      archived: true,
      expectedVersion: overdueCase.data.version,
      assigneeId: operatorId,
      dueAt: overdueCase.data.dueAt,
      dueTimezone: overdueCase.data.dueTimezone,
      priority: overdueCase.data.priority,
    });
    assert.equal(closedCase.status, 200, JSON.stringify(closedCase.data));
    assert.equal(closedCase.data.deadlineStatus, "closed");
    const closedTasks = await request(operatorId, "/work/my-tasks?includeClosed=true&deadlineStatus=closed");
    assert.ok(closedTasks.data.items.some((item: { entityId: number; deadlineStatus: string }) =>
      item.entityId === overdueCase.data.id && item.deadlineStatus === "closed"));
    const beforeClosedReminderCount = (await db
      .select()
      .from(workRemindersTable)
      .where(eq(workRemindersTable.workspaceId, space.id))).length;
    await processWorkReminders({ now: new Date(), dispatchPush: false, workspaceId: space.id });
    const afterClosedReminderCount = (await db
      .select()
      .from(workRemindersTable)
      .where(eq(workRemindersTable.workspaceId, space.id))).length;
    assert.equal(afterClosedReminderCount, beforeClosedReminderCount, "closed cases must not receive deadline reminders");

    const removed = await request(adminId, `/workspaces/${space.id}/members/${operatorId}`, "DELETE");
    assert.equal(removed.status, 200, JSON.stringify(removed.data));
    const retained = await db
      .select({ assigneeId: recordsTable.assigneeId })
      .from(recordsTable)
      .where(eq(recordsTable.id, recordIds[0]));
    assert.equal(retained[0]?.assigneeId, operatorId, "membership removal must preserve assignment history");
    const retainedCase = await db
      .select({ assigneeId: casesTable.assigneeId })
      .from(casesTable)
      .where(eq(casesTable.id, caseId));
    assert.equal(retainedCase[0]?.assigneeId, operatorId, "membership removal must preserve case assignment history");
    const formerAssigneeRecord = await request(adminId, `/records/${recordIds[0]}`);
    const formerAssigneeCase = await request(adminId, `/cases/${caseId}`);
    assert.equal(formerAssigneeRecord.data.assigneeActive, false);
    assert.equal(formerAssigneeCase.data.case.assigneeActive, false);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.delete(workRemindersTable).where(eq(workRemindersTable.workspaceId, space.id));
    if (accessRuleIds.length) {
      await db.delete(workspaceAccessRulesTable).where(inArray(workspaceAccessRulesTable.id, accessRuleIds));
    }
    await db.delete(recordHistoryTable).where(eq(recordHistoryTable.workspaceId, space.id));
    if (recordIds.length) await db.delete(recordsTable).where(inArray(recordsTable.id, recordIds));
    if (caseIds.length) await db.delete(casesTable).where(inArray(casesTable.id, caseIds));
    await db.delete(workspaceMembersTable).where(eq(workspaceMembersTable.workspaceId, space.id));
    await db.delete(workspacesTable).where(eq(workspacesTable.id, space.id));
    await db.delete(usersTable).where(inArray(usersTable.id, userIds));
  }
});
