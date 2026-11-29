CREATE TABLE `thread_actions` (
	`machine` text NOT NULL,
	`thread` text NOT NULL,
	`action` text NOT NULL,
	`at` integer NOT NULL,
	CONSTRAINT `thread_actions_pk` PRIMARY KEY(`machine`, `thread`)
);
