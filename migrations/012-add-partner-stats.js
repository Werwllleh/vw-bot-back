export const name = '012-add-partner-stats';

export async function up(sequelize) {
  const queryInterface = sequelize.getQueryInterface();
  const {DataTypes} = sequelize.Sequelize;

  const tables = await queryInterface.showAllTables();
  const normalized = tables.map((t) => (typeof t === 'string' ? t : t.tableName));

  if (!normalized.includes('partner_views')) {
    await queryInterface.createTable('partner_views', {
      id: {type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true},
      slug: {type: DataTypes.STRING(200), allowNull: false},
      visitorHash: {type: DataTypes.STRING(64), allowNull: false},
      viewDate: {type: DataTypes.DATEONLY, allowNull: false},
      createdAt: {type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW},
    });
    await queryInterface.addIndex('partner_views', ['slug', 'visitorHash', 'viewDate'], {
      unique: true,
      name: 'partner_views_slug_visitor_date_uniq',
    });
    await queryInterface.addIndex('partner_views', ['slug', 'viewDate'], {
      name: 'partner_views_slug_date_idx',
    });
    console.log('[migrate] таблица partner_views создана');
  }

  if (!normalized.includes('partner_clicks')) {
    await queryInterface.createTable('partner_clicks', {
      id: {type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true},
      slug: {type: DataTypes.STRING(200), allowNull: false},
      target: {type: DataTypes.STRING(40), allowNull: false},
      visitorHash: {type: DataTypes.STRING(64), allowNull: false},
      clickDate: {type: DataTypes.DATEONLY, allowNull: false},
      createdAt: {type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW},
    });
    await queryInterface.addIndex('partner_clicks', ['slug', 'clickDate'], {
      name: 'partner_clicks_slug_date_idx',
    });
    await queryInterface.addIndex('partner_clicks', ['slug', 'target'], {
      name: 'partner_clicks_slug_target_idx',
    });
    console.log('[migrate] таблица partner_clicks создана');
  }
}
