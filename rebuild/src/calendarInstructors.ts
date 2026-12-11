import type {Lesson,Reference} from './types';

export function assignedInstructors(lesson:Lesson){
  const ids=lesson.kind==='custom'?lesson.bookings.filter(b=>!b.removed).map(b=>b.instructor_id):[lesson.instructor_id];
  return [...new Set(ids.filter((id):id is string=>Boolean(id)))];
}

export function calendarInstructor(lesson:Lesson,id:string,references:Reference[]){
  const reference=references.find(instructor=>instructor.id===id);
  const assignment=lesson.kind==='custom'?lesson.bookings.find(b=>!b.removed&&b.instructor_id===id):lesson;
  return {id,name:reference?.name??assignment?.instructor_name,color:reference?.color??assignment?.instructor_color};
}

export function lessonInstructorDetails(lesson:Lesson,references:Reference[]){
  const instructors=new Map(assignedInstructors(lesson).map(id=>[id,calendarInstructor(lesson,id,references)]));
  if(lesson.kind==='custom')for(const booking of lesson.bookings){
    // Older public calendar responses included the custom booking's instructor name only.
    if(booking.removed||booking.instructor_id!==undefined||!booking.instructor_name)continue;
    const reference=references.find(instructor=>instructor.name===booking.instructor_name);
    const id=reference?.id??`name:${booking.instructor_name}`;
    if(!instructors.has(id))instructors.set(id,{id,name:booking.instructor_name,color:reference?.color??booking.instructor_color});
  }
  return [...instructors.values()];
}
