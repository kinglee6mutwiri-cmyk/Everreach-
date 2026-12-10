ALTER TABLE campaigns
ADD COLUMN theme_json TEXT NOT NULL DEFAULT '{}'
CHECK (json_valid(theme_json));

ALTER TABLE campaigns
ADD COLUMN questions_json TEXT NOT NULL DEFAULT '[]'
CHECK (json_valid(questions_json));
