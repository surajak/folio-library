import { relations, sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { StoredText } from "../../i18n/stored";

export const roleEnum = pgEnum("role", ["admin", "librarian", "member"]);
export const invitationStatus = pgEnum("invitation_status", ["active", "claimed", "revoked"]);
export const holdStatusEnum = pgEnum("hold_status", [
  "waiting", // in the queue
  "ready", // legacy: a copy was once reserved; now display-only and never blocks borrowing
  "fulfilled", // member borrowed the reserved copy
  "cancelled",
  "expired",
]);
export const copyConditionEnum = pgEnum("copy_condition", ["new", "good", "fair", "poor", "damaged"]);
export const copyStatusEnum = pgEnum("copy_status", [
  "active", // on the shelf or on loan
  "lost",
  "withdrawn", // removed from circulation (worn out, donated, ...)
]);
export const fineReasonEnum = pgEnum("fine_reason", ["overdue", "lost", "damaged"]);
export const fineStatusEnum = pgEnum("fine_status", ["open", "paid", "waived"]);
export const notificationKindEnum = pgEnum("notification_kind", [
  "due_soon",
  "overdue",
  "hold_ready",
  "fine",
  "request_fulfilled",
  "request_withdrawn",
  "request_expired",
  "return_confirmed",
  "return_withdrawn",
  "return_expired",
  "new_arrival",
]);
export const borrowRequestStatus = pgEnum("borrow_request_status", [
  "pending",
  "fulfilled",
  "withdrawn",
  "expired",
]);

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
};

/**
 * The single retained settings row stores library identity and circulation rules.
 */
export const libraries = pgTable("libraries", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  /** Short code used as the barcode prefix, e.g. "CEN" -> CEN-00042. */
  code: text("code").notNull().unique(),
  tagline: text("tagline"),
  loanDays: integer("loan_days").notNull().default(14),
  maxLoans: integer("max_loans").notNull().default(5),
  maxRenewals: integer("max_renewals").notNull().default(2),
  holdPickupDays: integer("hold_pickup_days").notNull().default(3),
  /**
   * Money is stored as integer minor units to avoid floating-point arithmetic. The column
   * names say "cents" for historical reasons; the unit is now paise, so 2500 is ₹25.00.
   * 0 turns fines off.
   */
  finePerDayCents: integer("fine_per_day_cents").notNull().default(2500),
  fineGraceDays: integer("fine_grace_days").notNull().default(0),
  maxFineCents: integer("max_fine_cents").notNull().default(100000),
  lostItemFeeCents: integer("lost_item_fee_cents").notNull().default(200000),
  /** Members can't borrow while they owe at least this much. 0 = never block. */
  blockAtCents: integer("block_at_cents").notNull().default(50000),
  /** Indian Rupees only. Validation rejects any other code before it reaches the database. */
  currency: text("currency").notNull().default("INR"),
  ...timestamps,
});

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  name: text("name"),
  image: text("image"),
  /** Nullable global role. Null means no app access. */
  role: roleEnum("role"),
  isDemo: boolean("is_demo").notNull().default(false),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  ...timestamps,
});

/** A single-use, expiring grant of a library role to an email address. */
export const invitations = pgTable(
  "invitations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    role: roleEnum("role").notNull().default("member"),
    status: invitationStatus("status").notNull().default("active"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    claimedBy: uuid("claimed_by").references(() => users.id, { onDelete: "set null" }),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    ...timestamps,
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("invitations_active_email_idx")
      .on(t.email)
      .where(sql`${t.status} = 'active'`),
    index("invitations_email_idx").on(t.email),
  ],
);

export const books = pgTable(
  "books",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    author: text("author").notNull(),
    isbn: text("isbn"),
    genre: text("genre"),
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    publishedYear: integer("published_year"),
    publisher: text("publisher"),
    pages: integer("pages"),
    language: text("language").notNull().default("English"),
    description: text("description"),
    coverUrl: text("cover_url"),
    /** Shelf / call number for the title. */
    location: text("location"),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("books_title_idx").on(t.title),
    index("books_author_idx").on(t.author),
  ],
);

/** A physical item. Loans are made against a specific copy, identified by its barcode. */
export const copies = pgTable(
  "copies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bookId: uuid("book_id")
      .notNull()
      .references(() => books.id, { onDelete: "cascade" }),
    barcode: text("barcode").notNull().unique(),
    condition: copyConditionEnum("condition").notNull().default("good"),
    status: copyStatusEnum("status").notNull().default("active"),
    note: text("note"),
    acquiredAt: timestamp("acquired_at", { withTimezone: true }).notNull().defaultNow(),
    ...timestamps,
  },
  (t) => [index("copies_book_idx").on(t.bookId)],
);

export const loans = pgTable(
  "loans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bookId: uuid("book_id")
      .notNull()
      .references(() => books.id, { onDelete: "cascade" }),
    copyId: uuid("copy_id")
      .notNull()
      .references(() => copies.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    issuedById: uuid("issued_by_id").references(() => users.id, { onDelete: "set null" }),
    borrowedAt: timestamp("borrowed_at", { withTimezone: true }).notNull().defaultNow(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    returnedAt: timestamp("returned_at", { withTimezone: true }),
    renewals: integer("renewals").notNull().default(0),
  },
  (t) => [
    index("loans_book_idx").on(t.bookId),
    index("loans_copy_idx").on(t.copyId),
    index("loans_user_idx").on(t.userId),
    index("loans_active_idx").on(t.returnedAt),
  ],
);

export const holds = pgTable(
  "holds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bookId: uuid("book_id")
      .notNull()
      .references(() => books.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: holdStatusEnum("status").notNull().default("waiting"),
    readyAt: timestamp("ready_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [index("holds_book_idx").on(t.bookId, t.status)],
);

export const borrowRequests = pgTable(
  "borrow_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bookId: uuid("book_id")
      .notNull()
      .references(() => books.id, { onDelete: "cascade" }),
    copyId: uuid("copy_id")
      .notNull()
      .references(() => copies.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    requestedDays: integer("requested_days").notNull(),
    status: borrowRequestStatus("status").notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    closedById: uuid("closed_by_id").references(() => users.id, { onDelete: "set null" }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closeReason: text("close_reason"),
  },
  (t) => [
    index("borrow_requests_book_status_idx").on(t.bookId, t.status),
    index("borrow_requests_user_status_idx").on(t.userId, t.status),
    index("borrow_requests_copy_status_idx").on(t.copyId, t.status),
  ],
);

export const returnRequestStatus = pgEnum("return_request_status", [
  "pending",
  "confirmed",
  "withdrawn",
  "expired",
]);

export const returnRequests = pgTable(
  "return_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    loanId: uuid("loan_id")
      .notNull()
      .references(() => loans.id, { onDelete: "cascade" }),
    bookId: uuid("book_id")
      .notNull()
      .references(() => books.id, { onDelete: "cascade" }),
    copyId: uuid("copy_id")
      .notNull()
      .references(() => copies.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: returnRequestStatus("status").notNull().default("pending"),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedById: uuid("closed_by_id").references(() => users.id, { onDelete: "set null" }),
    closeReason: text("close_reason"),
  },
  (t) => [
    index("return_requests_loan_status_idx").on(t.loanId, t.status),
    index("return_requests_user_requested_idx").on(t.userId, t.requestedAt),
    index("return_requests_status_expires_idx").on(t.status, t.expiresAt),
    uniqueIndex("return_requests_one_pending_per_loan_idx").on(t.loanId).where(sql`${t.status} = 'pending'`),
  ],
);

export const fines = pgTable(
  "fines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    loanId: uuid("loan_id").references(() => loans.id, { onDelete: "set null" }),
    amountCents: integer("amount_cents").notNull(),
    reason: fineReasonEnum("reason").notNull(),
    status: fineStatusEnum("status").notNull().default("open"),
    note: text("note"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedById: uuid("resolved_by_id").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index("fines_user_idx").on(t.userId)],
);

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: notificationKindEnum("kind").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    href: text("href"),
    /** Stops the daily job from sending the same reminder twice. */
    dedupeKey: text("dedupe_key").notNull().unique(),
    /** Title and body as message keys, so each reader sees them in their language. */
    i18n: jsonb("i18n").$type<{ title: StoredText; body: StoredText }>(),
    readAt: timestamp("read_at", { withTimezone: true }),
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [index("notifications_user_idx").on(t.userId, t.readAt)],
);

export const notificationPreferences = pgTable("notification_preferences", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  /** Master switch for browser push delivery. */
  enabled: boolean("enabled").notNull().default(false),
  /** Per-category switches. JSON so new categories need no schema migration. */
  categories: jsonb("categories")
    .$type<Record<string, boolean>>()
    .notNull()
    .default(sql`'{"due_reminders": true, "waitlist_available": true, "new_arrivals": true}'::jsonb`),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    ...timestamps,
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("push_subscriptions_user_idx").on(t.userId)],
);

export const pushDeliveries = pgTable(
  "push_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    notificationId: uuid("notification_id")
      .notNull()
      .references(() => notifications.id, { onDelete: "cascade" }),
    subscriptionId: uuid("subscription_id")
      .notNull()
      .references(() => pushSubscriptions.id, { onDelete: "cascade" }),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("push_deliveries_notification_subscription_idx").on(t.notificationId, t.subscriptionId)],
);

export const newArrivals = pgTable(
  "new_arrivals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bookId: uuid("book_id")
      .notNull()
      .references(() => books.id, { onDelete: "cascade" }),
    ...timestamps,
  },
  (t) => [uniqueIndex("new_arrivals_book_idx").on(t.bookId)],
);

export const newArrivalDispatches = pgTable(
  "new_arrival_dispatches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    body: text("body").notNull(),
    href: text("href").notNull(),
    bookCount: integer("book_count").notNull(),
    notificationId: uuid("notification_id").references(() => notifications.id, { onDelete: "set null" }),
    ...timestamps,
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (t) => [
    index("new_arrival_dispatches_user_created_idx").on(t.userId, t.createdAt),
    index("new_arrival_dispatches_user_sent_idx").on(t.userId, t.sentAt),
    uniqueIndex("new_arrival_dispatches_one_open_per_user_idx").on(t.userId).where(sql`${t.sentAt} is null`),
  ],
);

export const newArrivalDispatchBooks = pgTable(
  "new_arrival_dispatch_books",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    dispatchId: uuid("dispatch_id")
      .notNull()
      .references(() => newArrivalDispatches.id, { onDelete: "cascade" }),
    arrivalId: uuid("arrival_id")
      .notNull()
      .references(() => newArrivals.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [
    uniqueIndex("new_arrival_dispatch_books_dispatch_arrival_idx").on(t.dispatchId, t.arrivalId),
    uniqueIndex("new_arrival_dispatch_books_user_arrival_idx").on(t.userId, t.arrivalId),
    index("new_arrival_dispatch_books_arrival_idx").on(t.arrivalId),
  ],
);

export const newArrivalDeliveries = pgTable(
  "new_arrival_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    dispatchId: uuid("dispatch_id")
      .notNull()
      .references(() => newArrivalDispatches.id, { onDelete: "cascade" }),
    subscriptionId: uuid("subscription_id")
      .notNull()
      .references(() => pushSubscriptions.id, { onDelete: "cascade" }),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("new_arrival_deliveries_dispatch_subscription_idx").on(t.dispatchId, t.subscriptionId)],
);

export const reviews = pgTable(
  "reviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bookId: uuid("book_id")
      .notNull()
      .references(() => books.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    rating: integer("rating").notNull(),
    body: text("body"),
    ...timestamps,
  },
  (t) => [uniqueIndex("reviews_book_user_idx").on(t.bookId, t.userId)],
);

export const activity = pgTable(
  "activity",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    bookId: uuid("book_id").references(() => books.id, { onDelete: "set null" }),
    subjectUserId: uuid("subject_user_id").references(() => users.id, { onDelete: "set null" }),
    message: text("message").notNull(),
    /** The message as a key + parameters, rendered in the reader's language. */
    i18n: jsonb("i18n").$type<StoredText>(),
    ...timestamps,
  },
  (t) => [index("activity_created_idx").on(t.createdAt)],
);

export const librariesRelations = relations(libraries, ({ many }) => ({
  books: many(books),
}));

export const usersRelations = relations(users, ({ many }) => ({
  loans: many(loans),
  holds: many(holds),
  borrowRequests: many(borrowRequests),
  reviews: many(reviews),
  fines: many(fines),
}));

export const booksRelations = relations(books, ({ many }) => ({
  copies: many(copies),
  loans: many(loans),
  holds: many(holds),
  borrowRequests: many(borrowRequests),
  reviews: many(reviews),
}));

export const copiesRelations = relations(copies, ({ one, many }) => ({
  book: one(books, { fields: [copies.bookId], references: [books.id] }),
  loans: many(loans),
  borrowRequests: many(borrowRequests),
}));

export const loansRelations = relations(loans, ({ one }) => ({
  book: one(books, { fields: [loans.bookId], references: [books.id] }),
  copy: one(copies, { fields: [loans.copyId], references: [copies.id] }),
  user: one(users, { fields: [loans.userId], references: [users.id] }),
}));

export const holdsRelations = relations(holds, ({ one }) => ({
  book: one(books, { fields: [holds.bookId], references: [books.id] }),
  user: one(users, { fields: [holds.userId], references: [users.id] }),
}));

export const borrowRequestsRelations = relations(borrowRequests, ({ one }) => ({
  book: one(books, { fields: [borrowRequests.bookId], references: [books.id] }),
  copy: one(copies, { fields: [borrowRequests.copyId], references: [copies.id] }),
  user: one(users, { fields: [borrowRequests.userId], references: [users.id] }),
  closedBy: one(users, { fields: [borrowRequests.closedById], references: [users.id] }),
}));

export const finesRelations = relations(fines, ({ one }) => ({
  user: one(users, { fields: [fines.userId], references: [users.id] }),
  loan: one(loans, { fields: [fines.loanId], references: [loans.id] }),
}));

export const notificationsRelations = relations(notifications, ({ one }) => ({
  user: one(users, { fields: [notifications.userId], references: [users.id] }),
}));

export const pushDeliveriesRelations = relations(pushDeliveries, ({ one }) => ({
  notification: one(notifications, { fields: [pushDeliveries.notificationId], references: [notifications.id] }),
  subscription: one(pushSubscriptions, { fields: [pushDeliveries.subscriptionId], references: [pushSubscriptions.id] }),
}));

export const reviewsRelations = relations(reviews, ({ one }) => ({
  book: one(books, { fields: [reviews.bookId], references: [books.id] }),
  user: one(users, { fields: [reviews.userId], references: [users.id] }),
}));

export const activityRelations = relations(activity, ({ one }) => ({
  actor: one(users, { fields: [activity.actorId], references: [users.id] }),
  book: one(books, { fields: [activity.bookId], references: [books.id] }),
}));

export type Library = typeof libraries.$inferSelect;
export type User = typeof users.$inferSelect;
export type Role = (typeof roleEnum.enumValues)[number];
export type Invitation = typeof invitations.$inferSelect;
export type InvitationStatus = (typeof invitationStatus.enumValues)[number];
export type Book = typeof books.$inferSelect;
export type NewBook = typeof books.$inferInsert;
export type Copy = typeof copies.$inferSelect;
export type CopyCondition = (typeof copyConditionEnum.enumValues)[number];
export type Loan = typeof loans.$inferSelect;
export type Hold = typeof holds.$inferSelect;
export type BorrowRequest = typeof borrowRequests.$inferSelect;
export type BorrowRequestStatus = (typeof borrowRequestStatus.enumValues)[number];
export type ReturnRequest = typeof returnRequests.$inferSelect;
export type Fine = typeof fines.$inferSelect;
export type Notification = typeof notifications.$inferSelect;
export type NotificationPreference = typeof notificationPreferences.$inferSelect;
export type PushSubscription = typeof pushSubscriptions.$inferSelect;
export type NewArrival = typeof newArrivals.$inferSelect;
export type NewArrivalDispatch = typeof newArrivalDispatches.$inferSelect;
export type Review = typeof reviews.$inferSelect;
