module.exports = async (db) => {
  await db.query(`UPDATE users SET locale = 'ru'`);
  await db.query(`UPDATE users SET name = 'Анна (заказчик)' WHERE email = 'opdrachtgever@demo.davylen.nl'`);
  await db.query(`UPDATE users SET name = 'Богдан (исполнитель)' WHERE email = 'schilder@demo.davylen.nl'`);
};
