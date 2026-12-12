ALTER TABLE `builds` ADD `suggestions` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
UPDATE `events` SET `payload` = json_set(json_remove(`payload`, '$.build.pedagogy'), '$.build.suggestions', json('[]')) WHERE `kind` IN ('build.created', 'build.updated') AND json_type(`payload`, '$.build.suggestions') IS NULL;
