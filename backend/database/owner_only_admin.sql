-- Manual change for summaweb only. Do not run from the application.
-- Preflight must return one row (id 1). Keep the application offline during installation.
-- Requires InnoDB for rollback of rejected inserts. Back up before applying DDL.
SELECT id FROM users WHERE role = 'admin' ORDER BY id;

DELIMITER //
CREATE TRIGGER summa_owner_insert AFTER INSERT ON users
FOR EACH ROW
BEGIN
  -- AUTO_INCREMENT has been assigned at this point.
  IF NEW.role = 'admin' AND NEW.id <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Only the owner may be an administrator';
  END IF;
END//

CREATE TRIGGER summa_owner_update BEFORE UPDATE ON users
FOR EACH ROW
BEGIN
  IF (NEW.id <> 1 AND NEW.role = 'admin')
     OR ((OLD.id = 1 OR NEW.id = 1) AND OLD.id <> NEW.id)
     OR (OLD.id = 1 AND NOT (NEW.role <=> 'admin')) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Owner identity and role are reserved';
  END IF;
END//

CREATE TRIGGER summa_owner_delete BEFORE DELETE ON users
FOR EACH ROW
BEGIN
  IF OLD.id = 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Cannot delete the owner';
  END IF;
END//
DELIMITER ;

-- Rollback, only if reverting this migration:
-- DROP TRIGGER summa_owner_delete;
-- DROP TRIGGER summa_owner_update;
-- DROP TRIGGER summa_owner_insert;
