CREATE INDEX `events_agent_tag_sequence` ON `events` (`agent_id`,`tag`,`sequence`);--> statement-breakpoint
DROP INDEX IF EXISTS `events_thread_artifact`;--> statement-breakpoint
CREATE INDEX `events_thread_artifact` ON `events` (`thread_id`,`tag`,`at`,`sequence`) WHERE "events"."tag" = 'MessageCompleted' AND instr(json_extract("events"."payload", '$.text'), 'artifact') > 0;--> statement-breakpoint
CREATE INDEX `events_raw` ON `events` (`thread_id`) WHERE "events"."raw" IS NOT NULL;
