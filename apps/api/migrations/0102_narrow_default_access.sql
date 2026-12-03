-- The baseline is now Notes, Help Desk and Wiki. The `user` group, which every new account joins, was also granted these by
-- earlier migrations and the seed. Only those default grants go (a tier an admin raised stays, as do other groups' grants).
-- An admin can add any of them back in Admin > Groups.
DELETE FROM group_module_access
WHERE module_key IN ('monitoring', 'printers', 'planning_center', 'checklists', 'assets', 'livestreams') AND tier = 'user'
  AND group_id IN (SELECT id FROM groups WHERE name = 'user' AND is_system = true);
