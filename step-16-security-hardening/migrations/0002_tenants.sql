create table "tenantRegistry" (
  "orgId" text not null primary key references "organization" ("id") on delete cascade,
  "tier" text not null default 'shared' check ("tier" in ('shared', 'enterprise')),
  "databaseBinding" text not null default 'shared' check ("databaseBinding" in ('shared', 'enterprise')),
  "createdAt" date not null,
  "updatedAt" date not null
);

create index "tenantRegistry_tier_idx" on "tenantRegistry" ("tier");
create index "tenantRegistry_databaseBinding_idx" on "tenantRegistry" ("databaseBinding");
create unique index "member_organizationId_userId_uidx"
  on "member" ("organizationId", "userId");
