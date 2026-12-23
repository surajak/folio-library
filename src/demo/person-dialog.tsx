"use client";

import { useState, useTransition } from "react";
import { Loader2, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useI18n } from "@/i18n/client";
import type { Role } from "@/lib/db/schema";
import { addDemoPerson } from "./actions";

export function AddPersonDialog({ libraryName }: { libraryName: string }) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<Role>("member");
  const [pending, start] = useTransition();
  const { t } = useI18n();

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <UserPlus /> {t("members.addPerson")}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("members.addTitle", { library: libraryName })}</DialogTitle>
          <DialogDescription>{t("members.addBody")}</DialogDescription>
        </DialogHeader>
        <form
          id="person-form"
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            start(async () => {
              const result = await addDemoPerson({ email, name, role });
              if (result.ok) {
                toast.success(result.message);
                setOpen(false);
                setEmail("");
                setName("");
                setRole("member");
              } else {
                toast.error(result.error);
              }
            });
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="person-email">{t("members.email")}</Label>
            <Input id="person-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="person-name">{t("members.name")}</Label>
            <Input id="person-name" value={name} onChange={(event) => setName(event.target.value)} placeholder={t("members.optional")} />
          </div>
          <div className="grid gap-1.5">
            <Label>{t("members.role")}</Label>
            <Select value={role} onValueChange={(value) => setRole(value as Role)}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="member">{t("roles.member")}</SelectItem>
                <SelectItem value="librarian">{t("roles.librarian")}</SelectItem>
                <SelectItem value="admin">{t("roles.admin")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </form>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" form="person-form" disabled={pending}>
            {pending && <Loader2 className="animate-spin" />} {t("members.add")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
