const sequelize = require('./database');
const Test = require('./Test');
const PostCallAnalysis = require('./PostCallAnalysis');

Test.hasMany(PostCallAnalysis, { foreignKey: 'test_id' });
PostCallAnalysis.belongsTo(Test, { foreignKey: 'test_id' });

module.exports = {
  sequelize,
  Test,
  PostCallAnalysis,
};
