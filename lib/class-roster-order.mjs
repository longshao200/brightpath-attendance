export function classRosterStudents(rows) {
  const students=new Map();
  for(const row of rows){const id=String(row.student_id??row.id);students.set(id,{id,name:String(row.english_full_name??row.name)});}
  return [...students.values()].sort((a,b)=>a.name.localeCompare(b.name,'en')||a.id.localeCompare(b.id,'en'));
}
