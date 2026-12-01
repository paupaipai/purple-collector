-- Que lados de una card tienen una imagen de la comunidad en revision, de
-- cualquier persona. Para el modal de la photocard: "En revision" en el
-- recuadro del frente o del reverso, y asi no se envian repetidas.
--
-- SECURITY DEFINER porque la policy de lectura de card_images solo deja ver
-- las pendientes propias. No expone quien la envio ni la imagen: solo el lado
-- y si es de quien consulta.

create or replace function public.card_pending_sides(p_card_id integer)
returns table (side text, mine boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(ci.side, 'front') as side,
         bool_or(ci.contributed_by = auth.uid()) as mine
  from public.card_images ci
  where ci.card_id = p_card_id
    and ci.source_type = 'community'
    and ci.status = 'pending'
    and auth.uid() is not null
  group by coalesce(ci.side, 'front');
$$;

revoke execute on function public.card_pending_sides(integer) from public, anon;
grant execute on function public.card_pending_sides(integer) to authenticated;
