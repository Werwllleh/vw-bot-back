export const name = '011-add-email-notify-opt-in';

export async function up(sequelize) {
  const queryInterface = sequelize.getQueryInterface();
  const {DataTypes} = sequelize.Sequelize;

  const usersDesc = await queryInterface.describeTable('users');
  if (!usersDesc.notifyMeetEmail) {
    await queryInterface.addColumn('users', 'notifyMeetEmail', {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    console.log('[migrate] колонка users.notifyMeetEmail добавлена (default=false)');
  }
}
