const { ApplicationCommandOptionType } = require('discord.js');

module.exports = {
    config: {
        chat: {
            name: 'slap',
            description: 'Slaps someone: <author> slaps <user> around a bit with {object}',
            options: [
                {
                    type: ApplicationCommandOptionType.User,
                    name: 'user',
                    description: 'Select a user',
                    required: false
                }
            ]
        }
    },
    async execute(bot, action) {
        const user = await global.tools.pickuser(action, 'user');
        const count = global.stats.inc('slap'), mile = global.stats.milestone(count, 'slap to be delivered');
        const embed = {
            color: 0x8888ff,
            description: `🐟 **Slap** — <@${action.user.id}> slaps <@${user.id}> around a bit with `
        };
        if (mile) embed.footer = { text: mile };
        embed.description += global.dict.query('object', action.user, user);
        await action.reply({ embeds: [ embed ] });
    },
};
