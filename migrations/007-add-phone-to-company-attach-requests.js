export const name = '007-add-phone-to-company-attach-requests';

export async function up(sequelize) {
  const queryInterface = sequelize.getQueryInterface();
  const columns = await queryInterface.describeTable('company_attach_requests');

  if (!columns.phone) {
    await queryInterface.addColumn('company_attach_requests', 'phone', {
      type: sequelize.Sequelize.STRING(32),
      allowNull: true,
    });
    console.log('[migrate] колонка company_attach_requests.phone добавлена');
  }
}
