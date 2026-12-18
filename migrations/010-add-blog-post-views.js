export const name = '010-add-blog-post-views';

export async function up(sequelize) {
  const queryInterface = sequelize.getQueryInterface();
  const {DataTypes} = sequelize.Sequelize;
  const tables = await queryInterface.showAllTables();
  const normalized = tables.map((t) => (typeof t === 'string' ? t : t.tableName));

  if (!normalized.includes('blog_post_views')) {
    await queryInterface.createTable('blog_post_views', {
      id: {type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true},
      slug: {type: DataTypes.STRING(200), allowNull: false},
      visitorHash: {type: DataTypes.STRING(64), allowNull: false},
      viewDate: {type: DataTypes.DATEONLY, allowNull: false},
      createdAt: {type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW},
    });
    await queryInterface.addIndex('blog_post_views', ['slug', 'visitorHash', 'viewDate'], {
      unique: true,
      name: 'blog_post_views_slug_visitor_date_uidx',
    });
    await queryInterface.addIndex('blog_post_views', ['slug'], {
      name: 'blog_post_views_slug_idx',
    });
    console.log('[migrate] таблица blog_post_views создана');
  }
}
