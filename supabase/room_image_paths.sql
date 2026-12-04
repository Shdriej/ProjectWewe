begin;

update public.rooms
set image_paths = array[
  'assets/images/rooms/writingroom.jpg',
  'assets/images/room-1/wide.jpg'
]
where lower(name) = 'the writing room'
  and cardinality(image_paths) = 0;

update public.rooms
set image_paths = array[
  'assets/images/rooms/liveroom.jpg',
  'assets/images/room-1/drums.jpg'
]
where lower(name) = 'the live room'
  and cardinality(image_paths) = 0;

update public.rooms
set image_paths = array['assets/images/rooms/booth.jpg']
where lower(name) = 'the booth'
  and cardinality(image_paths) = 0;

update public.rooms
set image_paths = array['assets/images/rooms/kerwinroom.jpg']
where lower(name) like '%kerwin%'
  and cardinality(image_paths) = 0;

commit;
