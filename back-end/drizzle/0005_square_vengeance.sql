CREATE TABLE `settings` (
	`user_id` text PRIMARY KEY NOT NULL,
	`model` text,
	`effort` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
