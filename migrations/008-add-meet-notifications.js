export const name = '008-add-meet-notifications';

export async function up(sequelize) {
  const queryInterface = sequelize.getQueryInterface();
  const {DataTypes} = sequelize.Sequelize;

  const usersDesc = await queryInterface.describeTable('users');
  if (!usersDesc.notifyMeetTelegram) {
    await queryInterface.addColumn('users', 'notifyMeetTelegram', {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    });
    console.log('[migrate] колонка users.notifyMeetTelegram добавлена');
  }

  const tables = await queryInterface.showAllTables();
  const normalized = tables.map((t) => (typeof t === 'string' ? t : t.tableName));
  if (!normalized.includes('push_subscriptions')) {
    await queryInterface.createTable('push_subscriptions', {
      id: {type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true},
      endpoint: {type: DataTypes.TEXT, allowNull: false, unique: true},
      p256dh: {type: DataTypes.TEXT, allowNull: false},
      auth: {type: DataTypes.TEXT, allowNull: false},
      chatId: {type: DataTypes.BIGINT, allowNull: true},
      userAgent: {type: DataTypes.STRING(300), allowNull: true},
      createdAt: {type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW},
      updatedAt: {type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW},
    });
    await queryInterface.addIndex('push_subscriptions', ['chatId']);
    await queryInterface.addIndex('push_subscriptions', ['createdAt']);
    console.log('[migrate] таблица push_subscriptions создана');
  }
}
