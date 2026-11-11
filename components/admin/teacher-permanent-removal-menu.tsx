import { MoreVertical, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

export function TeacherPermanentRemovalMenu({ teacher, role, onRemove }: { teacher: Record<string, unknown>; role: string; onRemove: (teacher: Record<string, unknown>) => void }) {
  if (role !== "MAIN_ADMIN" || teacher.status !== "DISABLED") return null;
  return <DropdownMenu><DropdownMenuTrigger asChild><Button size="icon" variant="ghost" aria-label={`More Actions for ${String(teacher.english_name)}`} title="More Actions"><MoreVertical /></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem variant="destructive" onSelect={() => onRemove(teacher)}><Trash2 /> Permanently Remove</DropdownMenuItem></DropdownMenuContent></DropdownMenu>;
}
