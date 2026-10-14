-- C25a：影院头图、影片海报。只加列/约束，老数据默认「没图」（页面用片名首字色块垫底）。
ALTER TABLE "cinemas" ADD COLUMN "cover_image" text;
--> statement-breakpoint
ALTER TABLE "cinemas" ADD CONSTRAINT "cinemas_cover_image_length_check" CHECK ("cinemas"."cover_image" IS NULL OR length("cinemas"."cover_image") <= 400000);
--> statement-breakpoint
ALTER TABLE "films" ADD COLUMN "poster_image" text;
--> statement-breakpoint
ALTER TABLE "films" ADD CONSTRAINT "films_poster_image_length_check" CHECK ("films"."poster_image" IS NULL OR length("films"."poster_image") <= 400000);
