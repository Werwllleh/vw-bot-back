export const name = '006-add-company-attach-requests';

export async function up(sequelize) {
  const queryInterface = sequelize.getQueryInterface();
  const tables = await queryInterface.showAllTables();
  const normalized = tables.map((t) => (typeof t === 'string' ? t : t.tableName));

  if (!normalized.includes('company_attach_requests')) {
    const {DataTypes} = sequelize.Sequelize;
    await queryInterface.createTable('company_attach_requests', {
      id: {type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true},
      userId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        references: {model: 'users', key: 'id'},
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      companyId: {type: DataTypes.INTEGER, allowNull: false},
      companyTitle: {type: DataTypes.STRING, allowNull: true},
      companySlug: {type: DataTypes.STRING, allowNull: true},
      status: {type: DataTypes.STRING(24), allowNull: false, defaultValue: 'pending'},
      comment: {type: DataTypes.TEXT, allowNull: true},
      rejectReason: {type: DataTypes.TEXT, allowNull: true},
      reviewedBy: {type: DataTypes.BIGINT, allowNull: true},
      reviewedAt: {type: DataTypes.DATE, allowNull: true},
      createdAt: {type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW},
      updatedAt: {type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW},
    });
    await queryInterface.addIndex('company_attach_requests', ['status', 'createdAt']);
    await queryInterface.addIndex('company_attach_requests', ['companyId', 'status']);
    await queryInterface.addIndex('company_attach_requests', ['userId', 'companyId', 'status']);
    console.log('[migrate] таблица company_attach_requests создана');
  }
}
