export const name = '013-add-car-transfer-requests';

export async function up(sequelize) {
  const queryInterface = sequelize.getQueryInterface();
  const tables = await queryInterface.showAllTables();
  const normalized = tables.map((t) => (typeof t === 'string' ? t : t.tableName));

  if (!normalized.includes('car_transfer_requests')) {
    const {DataTypes} = sequelize.Sequelize;
    await queryInterface.createTable('car_transfer_requests', {
      id: {type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true},
      carId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        references: {model: 'cars', key: 'id'},
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      requesterChatId: {
        type: DataTypes.BIGINT,
        allowNull: false,
        references: {model: 'users', key: 'chatId'},
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      currentOwnerChatId: {
        type: DataTypes.BIGINT,
        allowNull: false,
      },
      carNumber: {type: DataTypes.STRING(32), allowNull: false},
      carTitle: {type: DataTypes.STRING(255), allowNull: true},
      status: {type: DataTypes.STRING(24), allowNull: false, defaultValue: 'pending'},
      comment: {type: DataTypes.TEXT, allowNull: false},
      rejectReason: {type: DataTypes.TEXT, allowNull: true},
      ownerNotified: {type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false},
      reviewedBy: {type: DataTypes.BIGINT, allowNull: true},
      reviewedAt: {type: DataTypes.DATE, allowNull: true},
      createdAt: {type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW},
      updatedAt: {type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW},
    });
    await queryInterface.addIndex('car_transfer_requests', ['status', 'createdAt']);
    await queryInterface.addIndex('car_transfer_requests', ['carId', 'status']);
    await queryInterface.addIndex('car_transfer_requests', ['requesterChatId', 'carId', 'status']);
    console.log('[migrate] таблица car_transfer_requests создана');
  }
}
