export const name = '009-telegram-notify-opt-in';

export async function up(sequelize) {
  await sequelize.query(
    'ALTER TABLE "public"."users" ALTER COLUMN "notifyMeetTelegram" SET DEFAULT false;',
  );
  await sequelize.query(
    'UPDATE "public"."users" SET "notifyMeetTelegram" = false WHERE "notifyMeetTelegram" = true;',
  );
  console.log('[migrate] users.notifyMeetTelegram переведён на явное согласие (default=false)');
}
