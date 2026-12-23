import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { activity, borrowRequests, holds, notifications } from "@/lib/db/schema";
import { resetDemoData } from "@/demo/reset";
import { seedDemo } from "@/demo/seed";
import { createBorrowRequest, listMemberRequests } from "@/lib/borrow-requests";
import { createReturnRequest } from "@/lib/return-requests";
import { returnRequests } from "@/lib/db/schema";
import { DAY, createTestDb, makeBook, makeLibrary, makeLoan, makeUser } from "./helpers/db";

vi.mock("@/lib/db/client", () => ({ getDb: vi.fn() }));
vi.mock("@/demo/reset", () => ({ resetDemoData: vi.fn() }));
vi.mock("@/demo/seed", () => ({ seedDemo: vi.fn() }));

describe("daily cron route", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubEnv("CRON_SECRET", "cron-secret");
    vi.stubEnv("DEMO_RESET", "true");
  });

  it("skips demo reset but creates reminders in production mode without touching holds", async () => {
    vi.stubEnv("FOLIO_MODE", "production");
    const db = await createTestDb();
    await makeLibrary(db);
    const [expiredHolder, waitingHolder, borrower] = [
      await makeUser(db),
      await makeUser(db),
      await makeUser(db),
    ];
    const holdBook = await makeBook(db, 1, "Hold book");
    const [expiredHold] = await db
      .insert(holds)
      .values({
        bookId: holdBook.id,
        userId: expiredHolder.id,
        status: "ready",
        readyAt: new Date(Date.now() - DAY),
        expiresAt: new Date(Date.now() - 1),
      })
      .returning();
    const [waitingHold] = await db
      .insert(holds)
      .values({ bookId: holdBook.id, userId: waitingHolder.id })
      .returning();
    const overdueBook = await makeBook(db, 1, "Overdue book");
    await makeLoan(db, overdueBook.id, borrower.id, -8);
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { GET } = await import("@/app/api/cron/daily/route");
    const response = await GET(
      new Request("http://localhost/api/cron/daily", {
        headers: { authorization: "Bearer cron-secret" },
      }),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ ok: true, reminders: { created: 1 } });
    expect(body).not.toHaveProperty("demoReset");
    expect(body).not.toHaveProperty("expiredHoldsProcessed");
    expect(resetDemoData).not.toHaveBeenCalled();
    expect(seedDemo).not.toHaveBeenCalled();
    expect((await db.query.holds.findFirst({ where: eq(holds.id, expiredHold.id) }))?.status).toBe("ready");
    expect((await db.query.holds.findFirst({ where: eq(holds.id, waitingHold.id) }))?.status).toBe("waiting");
    expect(await db.query.notifications.findMany({ where: eq(notifications.kind, "overdue") })).toHaveLength(1);
  }, 60_000);

  it("expires lapsed requests, notifies once, and leaves closed requests untouched", async () => {
    vi.stubEnv("FOLIO_MODE", "production");
    const db = await createTestDb();
    await makeLibrary(db);
    const [expiredMember, fulfilledMember, withdrawnMember] = await Promise.all([makeUser(db), makeUser(db), makeUser(db)]);
    const [expiredBook, fulfilledBook, withdrawnBook] = await Promise.all([
      makeBook(db, 1, "Expired request book"),
      makeBook(db, 1, "Fulfilled request book"),
      makeBook(db, 1, "Withdrawn request book"),
    ]);
    const expiredRequest = await createBorrowRequest(db, { bookId: expiredBook.id, userId: expiredMember.id });
    const fulfilledRequest = await createBorrowRequest(db, { bookId: fulfilledBook.id, userId: fulfilledMember.id });
    const withdrawnRequest = await createBorrowRequest(db, { bookId: withdrawnBook.id, userId: withdrawnMember.id });
    await db.update(borrowRequests).set({ expiresAt: new Date(Date.now() - 1) }).where(eq(borrowRequests.id, expiredRequest.id));
    await db.update(borrowRequests).set({ status: "fulfilled" }).where(eq(borrowRequests.id, fulfilledRequest.id));
    await db.update(borrowRequests).set({ status: "withdrawn" }).where(eq(borrowRequests.id, withdrawnRequest.id));
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { GET } = await import("@/app/api/cron/daily/route");
    const request = new Request("http://localhost/api/cron/daily", {
      headers: { authorization: "Bearer cron-secret" },
    });
    const response = await GET(request);
    const rerunResponse = await GET(request);

    expect(response.status).toBe(200);
    expect(rerunResponse.status).toBe(200);
    expect(await db.query.borrowRequests.findFirst({ where: eq(borrowRequests.id, expiredRequest.id) })).toMatchObject({ status: "expired", closeReason: "time" });
    expect(await db.query.borrowRequests.findFirst({ where: eq(borrowRequests.id, fulfilledRequest.id) })).toMatchObject({ status: "fulfilled" });
    expect(await db.query.borrowRequests.findFirst({ where: eq(borrowRequests.id, withdrawnRequest.id) })).toMatchObject({ status: "withdrawn" });
    expect(await db.select().from(notifications).where(eq(notifications.userId, expiredMember.id))).toMatchObject([
      { kind: "request_expired", dedupeKey: `borrow_request:${expiredRequest.id}:expired` },
    ]);
    expect(await db.select().from(activity).where(eq(activity.action, "loan.request.expired"))).toHaveLength(1);
  });

  it("treats a lapsed request as expired on a member read without running the sweep", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const member = await makeUser(db);
    const book = await makeBook(db);
    const request = await createBorrowRequest(db, { bookId: book.id, userId: member.id });
    await db.update(borrowRequests).set({ expiresAt: new Date(Date.now() - 1) }).where(eq(borrowRequests.id, request.id));

    const listed = await listMemberRequests(db, member.id);

    expect(listed).toMatchObject([{ id: request.id, status: "expired" }]);
    expect(await db.query.borrowRequests.findFirst({ where: eq(borrowRequests.id, request.id) })).toMatchObject({ status: "pending" });
  });

  it("expires return requests in the daily job", async () => {
    vi.stubEnv("FOLIO_MODE", "production");
    const db = await createTestDb();
    await makeLibrary(db);
    const member = await makeUser(db);
    const book = await makeBook(db, 1, "Return request book");
    const loan = await makeLoan(db, book.id, member.id);
    const request = await createReturnRequest(db, { loanId: loan.id, userId: member.id });
    await db.update(returnRequests).set({ expiresAt: new Date(Date.now() - 1) }).where(eq(returnRequests.id, request.id));
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { GET } = await import("@/app/api/cron/daily/route");
    const response = await GET(
      new Request("http://localhost/api/cron/daily", {
        headers: { authorization: "Bearer cron-secret" },
      }),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.expiredReturnRequests).toBe(1);
    expect(await db.query.returnRequests.findFirst({ where: eq(returnRequests.id, request.id) })).toMatchObject({
      status: "expired",
      closeReason: "time",
    });
  });

  it("runs demo reset only when mode is demo", async () => {
    vi.stubEnv("FOLIO_MODE", "demo");
    const db = await createTestDb();
    await makeLibrary(db);
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { GET } = await import("@/app/api/cron/daily/route");
    const response = await GET(
      new Request("http://localhost/api/cron/daily", {
        headers: { authorization: "Bearer cron-secret" },
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, demoReset: true });
    expect(resetDemoData).toHaveBeenCalledOnce();
    expect(seedDemo).toHaveBeenCalledOnce();
  });
});
