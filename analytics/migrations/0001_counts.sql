CREATE TABLE daily_totals (
  day TEXT PRIMARY KEY,
  visitors INTEGER NOT NULL
);

CREATE TABLE daily_visitors (
  day TEXT NOT NULL,
  visitor TEXT NOT NULL,
  PRIMARY KEY (day, visitor)
);

CREATE TRIGGER count_new_visitor AFTER INSERT ON daily_visitors
BEGIN
  INSERT INTO daily_totals (day, visitors) VALUES (NEW.day, 1)
  ON CONFLICT (day) DO UPDATE SET visitors = visitors + 1;
END;

CREATE TABLE presence (
  visitor TEXT PRIMARY KEY,
  seen_at INTEGER NOT NULL
);

CREATE INDEX presence_by_time ON presence (seen_at);
