CREATE TABLE `import_batches` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`filename` text NOT NULL,
	`total_rows` integer DEFAULT 0 NOT NULL,
	`inserted_rows` integer DEFAULT 0 NOT NULL,
	`duplicate_rows` integer DEFAULT 0 NOT NULL,
	`imported_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `notes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`position_id` integer,
	`setup_id` integer,
	`body` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`position_id`) REFERENCES `positions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`setup_id`) REFERENCES `setups`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `notes_position_idx` ON `notes` (`position_id`);--> statement-breakpoint
CREATE INDEX `notes_setup_idx` ON `notes` (`setup_id`);--> statement-breakpoint
CREATE TABLE `position_tags` (
	`position_id` integer NOT NULL,
	`tag_id` integer NOT NULL,
	PRIMARY KEY(`position_id`, `tag_id`),
	FOREIGN KEY (`position_id`) REFERENCES `positions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`tag_id`) REFERENCES `tags`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `positions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`fingerprint` text NOT NULL,
	`market_tag` text NOT NULL,
	`ticker` text NOT NULL,
	`side` text NOT NULL,
	`entry_time` text NOT NULL,
	`exit_time` text,
	`duration_sec` integer,
	`qty` real,
	`avg_entry_price` real,
	`exit_price` real,
	`notional` real,
	`turnover` real,
	`leverage` real,
	`pnl_gross` real,
	`pnl_net` real,
	`fees` real,
	`funding` real,
	`percent` real,
	`net_profit_percent` real,
	`mae_percent` real,
	`mfe_percent` real,
	`planned_risk_usd` real,
	`setup_id` integer,
	`import_batch_id` integer,
	`created_at` text NOT NULL,
	FOREIGN KEY (`setup_id`) REFERENCES `setups`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`import_batch_id`) REFERENCES `import_batches`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `positions_fingerprint_unique` ON `positions` (`fingerprint`);--> statement-breakpoint
CREATE INDEX `positions_ticker_idx` ON `positions` (`ticker`);--> statement-breakpoint
CREATE INDEX `positions_entry_time_idx` ON `positions` (`entry_time`);--> statement-breakpoint
CREATE INDEX `positions_setup_idx` ON `positions` (`setup_id`);--> statement-breakpoint
CREATE TABLE `setup_tags` (
	`setup_id` integer NOT NULL,
	`tag_id` integer NOT NULL,
	PRIMARY KEY(`setup_id`, `tag_id`),
	FOREIGN KEY (`setup_id`) REFERENCES `setups`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`tag_id`) REFERENCES `tags`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `setups` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ticker` text NOT NULL,
	`side` text NOT NULL,
	`origin` text DEFAULT 'auto' NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `tags` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`is_preset` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tags_name_unique` ON `tags` (`name`);