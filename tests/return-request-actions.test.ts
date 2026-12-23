import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { loans, returnRequests } from "@/lib/db/schema";
import { createReturnRequest } from "@/lib/return-requests";
import { createTestDb, makeBook, makeLibrary, makeLoan, makeUser } from "./helpers/db";
import type { DB } from "@/lib/db/client";

vi.mock("@/lib/db/client", () => ({ getDb: vi.fn() }));
vi.mock("@/i18n/server", () => ({ getI18n: async () => ({ t: (key: string) => key, tk: (key: string) => key }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));
// Mock only the session source; the real authorize/getCurrentUser gate still runs.
vi.mock("@/auth", () => ({ auth: vi.fn() }));

let db: DB;

const signInAs = async (userId: string | null) => {
  const { auth } = await import("@/auth");
  vi.mocked(auth).mockResolvedValue(userId ? ({ user: { id: userId } } as never) : (null as never));
};

beforeEach(async () => {
  vi.clearAllMocks();
  db = await createTestDb();
  await makeLibrary(db);
  vi.mocked(getDb).mockResolvedValue(db as never);
});

describe("return request actions", () => {
  it("a member can request a return for their own loan", async () => {
    const member = await makeUser(db, "member");
    const book = await makeBook(db, 1, "Return Requested");
    const loan = await makeLoan(db, book.id, member.id);
    await signInAs(member.id);

    const { requestReturn } = await import("@/lib/actions/return-requests");
    const res = await requestReturn(loan.id);

    expect(res).toMatchObject({ ok: true, message: "actions.returnRequested" });
    expect(await db.query.returnRequests.findFirst({ where: eq(returnRequests.loanId, loan.id) })).toMatchObject({
      status: "pending",
      userId: member.id,
    });
  });

  it("a member cannot request a return for another member's loan", async () => {
    const owner = await makeUser(db, "member");
    const other = await makeUser(db, "member");
    const book = await makeBook(db, 1, "Owned Loan");
    const loan = await makeLoan(db, book.id, owner.id);
    await signInAs(other.id);

    const { requestReturn } = await import("@/lib/actions/return-requests");
    const res = await requestReturn(loan.id);

    expect(res.ok).toBe(false);
    expect(await db.select().from(returnRequests)).toHaveLength(0);
  });

  it("a member cannot confirm a return request", async () => {
    const member = await makeUser(db, "member");
    const book = await makeBook(db, 1, "Guarded Return");
    const loan = await makeLoan(db, book.id, member.id);
    const request = await createReturnRequest(db, { loanId: loan.id, userId: member.id });
    await signInAs(member.id);

    const { confirmReturnRequestAction } = await import("@/lib/actions/return-requests");
    const res = await confirmReturnRequestAction(request.id);

    expect(res).toMatchObject({ ok: false, error: "errors.noPermission" });
    expect((await db.query.returnRequests.findFirst({ where: eq(returnRequests.id, request.id) }))?.status).toBe("pending");
  });

  it("staff confirm a return request", async () => {
    const member = await makeUser(db, "member");
    const staff = await makeUser(db, "librarian");
    const book = await makeBook(db, 1, "Staff Confirmed");
    const loan = await makeLoan(db, book.id, member.id);
    const request = await createReturnRequest(db, { loanId: loan.id, userId: member.id });
    await signInAs(staff.id);

    const { confirmReturnRequestAction } = await import("@/lib/actions/return-requests");
    const res = await confirmReturnRequestAction(request.id);

    expect(res).toMatchObject({ ok: true, message: "actions.returnRequestConfirmed" });
    expect((await db.query.returnRequests.findFirst({ where: eq(returnRequests.id, request.id) }))?.status).toBe("confirmed");
  });

  it("staff can withdraw any request; another member cannot withdraw", async () => {
    const owner = await makeUser(db, "member");
    const stranger = await makeUser(db, "member");
    const staff = await makeUser(db, "librarian");
    const book = await makeBook(db, 1, "Withdraw Return");
    const loan = await makeLoan(db, book.id, owner.id);
    const request = await createReturnRequest(db, { loanId: loan.id, userId: owner.id });

    await signInAs(stranger.id);
    const { withdrawReturnRequestAction } = await import("@/lib/actions/return-requests");
    const denied = await withdrawReturnRequestAction(request.id);
    expect(denied.ok).toBe(false);

    await signInAs(staff.id);
    const allowed = await withdrawReturnRequestAction(request.id);
    expect(allowed).toMatchObject({ ok: true, message: "actions.returnRequestWithdrawn" });
    expect((await db.query.returnRequests.findFirst({ where: eq(returnRequests.id, request.id) }))?.status).toBe("withdrawn");
  });

  it("member self-return is refused by the returnBook action", async () => {
    const member = await makeUser(db, "member");
    const book = await makeBook(db, 1, "Self Return Blocked");
    const loan = await makeLoan(db, book.id, member.id);
    await signInAs(member.id);

    const { returnBook } = await import("@/lib/actions/loans");
    const res = await returnBook(loan.id);

    expect(res).toMatchObject({ ok: false, error: "errors.noPermission" });
    expect((await db.query.loans.findFirst({ where: eq(loans.id, loan.id) }))?.returnedAt).toBeNull();
  });
});
