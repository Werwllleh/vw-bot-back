export const name = '005-add-car-image-focal-point';

export async function up(sequelize) {
  const queryInterface = sequelize.getQueryInterface();
  const columns = await queryInterface.describeTable('carsImages');

  if (!columns.focalX) {
    await queryInterface.addColumn('carsImages', 'focalX', {
      type: sequelize.Sequelize.INTEGER,
      allowNull: false,
      defaultValue: 50,
    });
    console.log('[migrate] колонка carsImages.focalX добавлена');
  }

  if (!columns.focalY) {
    await queryInterface.addColumn('carsImages', 'focalY', {
      type: sequelize.Sequelize.INTEGER,
      allowNull: false,
      defaultValue: 50,
    });
    console.log('[migrate] колонка carsImages.focalY добавлена');
  }
}
